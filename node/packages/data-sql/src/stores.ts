import { randomUUID } from 'node:crypto'
import { type InboxStore, type OutboxStore, requireTransaction, type TransactionalUnitOfWork } from '@leonardopottmayer/tars-data'
import type { SqlDialect } from './dialects.js'

/** Runs SQL inside a transaction. Parameters are written `?`; the connector turns them into its driver's syntax. */
export interface SqlExecutor {
  /** Runs one statement and resolves to its rows (none for a statement that returns none). */
  query(sql: string, params: readonly unknown[]): Promise<Record<string, unknown>[]>
}

/** A SQL database seen through one driver or ORM: how it opens transactions and runs SQL in them. */
export interface SqlDatabase<Tx = unknown> {
  readonly dialect: SqlDialect
  readonly unitOfWork: TransactionalUnitOfWork<Tx>
  executor(tx: Tx): SqlExecutor
}

export interface SqlStoreOptions {
  /** The table, with its schema when it has one: `orders.tars_outbox_message`. */
  table?: string
}

const OUTBOX_COLUMNS = 'id, attempts, event_id, event_type, event_version, payload, headers, occurred_at'
const PENDING = 0
const DISPATCHED = 1
const DEAD = 2

/** The outbox in a SQL table (the `sql/outbox.*.sql` scripts create it), with the names Tars for .NET uses. */
export function sqlOutbox<Tx>(database: SqlDatabase<Tx>, { table = 'tars_outbox_message' }: SqlStoreOptions = {}): OutboxStore {
  const { dialect, unitOfWork } = database
  const current = () => database.executor(requireTransaction(unitOfWork))
  const run = <T>(work: (sql: SqlExecutor) => Promise<T>) => unitOfWork.run(() => work(current()))
  const inList = (ids: readonly unknown[]) => ids.map(() => dialect.uuid).join(', ')

  return {
    async add(message) {
      const now = dialect.time(new Date())
      const headers = JSON.stringify({ contentType: message.contentType, routingKey: message.routingKey, keyed: message.keyed })
      await current().query(
        `INSERT INTO ${table} (id, event_id, event_type, event_version, payload, headers, occurred_at, created_at, status, attempts, next_attempt_at) VALUES (${dialect.uuid}, ${dialect.uuid}, ?, ?, ?, ?, ?, ?, ${PENDING}, 0, ?)`,
        [randomUUID(), message.eventId, message.name, message.version, message.body, headers, dialect.time(new Date(message.occurredAt)), now, now],
      )
    },

    lease: (now, until, batchSize) =>
      run(async (sql) => {
        const due = {
          columns: OUTBOX_COLUMNS,
          table,
          where: `status = ${PENDING} AND next_attempt_at <= ?`,
          order: 'next_attempt_at, id',
          limit: batchSize,
          lock: true,
        }
        let rows: Record<string, unknown>[]
        if (dialect.claim) {
          rows = (await sql.query(dialect.claim({ ...due, set: 'next_attempt_at = ?' }), [dialect.time(now), dialect.time(until)])).map(lowerKeys)
        } else {
          rows = (await sql.query(dialect.select(due), [dialect.time(now)])).map(lowerKeys)
          if (rows.length > 0)
            await sql.query(`UPDATE ${table} SET next_attempt_at = ? WHERE id IN (${inList(rows)})`, [dialect.time(until), ...rows.map((r) => r.id)])
        }
        if (rows.length === 0) return []
        return rows.map((row) => {
          const headers = JSON.parse(String(row.headers)) as { contentType: string; routingKey: string; keyed: boolean }
          return {
            id: String(row.id),
            attempts: Number(row.attempts),
            message: {
              eventId: String(row.event_id).toLowerCase(),
              name: String(row.event_type),
              version: Number(row.event_version),
              occurredAt: new Date(row.occurred_at as string).toISOString(),
              keyed: headers.keyed,
              routingKey: headers.routingKey,
              contentType: headers.contentType,
              body: String(row.payload),
            },
          }
        })
      }),

    async dispatched(id, now) {
      await run((sql) =>
        sql.query(`UPDATE ${table} SET status = ${DISPATCHED}, processed_at = ?, next_attempt_at = NULL, error = NULL WHERE id = ${dialect.uuid}`, [dialect.time(now), id]),
      )
    },

    async failed(id, attempts, error, nextAttemptAt) {
      await run((sql) =>
        sql.query(`UPDATE ${table} SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = ${dialect.uuid}`, [
          nextAttemptAt ? PENDING : DEAD,
          attempts,
          error.slice(0, 2000),
          nextAttemptAt ? dialect.time(nextAttemptAt) : null,
          id,
        ]),
      )
    },

    purge: (before, batchSize) =>
      run(async (sql) => {
        const select = dialect.select({ columns: 'id', table, where: `status = ${DISPATCHED} AND processed_at < ?`, order: 'processed_at', limit: batchSize })
        const ids = (await sql.query(select, [dialect.time(before)])).map((r) => lowerKeys(r).id)
        if (ids.length > 0) await sql.query(`DELETE FROM ${table} WHERE id IN (${inList(ids)})`, ids)
        return ids.length
      }),
  }
}

/** The inbox in a SQL table (the `sql/inbox.*.sql` scripts create it), with the names Tars for .NET uses. */
export function sqlInbox<Tx>(database: SqlDatabase<Tx>, { table = 'tars_inbox_message' }: SqlStoreOptions = {}): InboxStore {
  return {
    async claim(consumer, eventId, eventType, now) {
      const sql = database.executor(requireTransaction(database.unitOfWork))
      const seen = await sql.query(`SELECT event_type FROM ${table} WHERE consumer = ? AND event_id = ${database.dialect.uuid}`, [consumer, eventId])
      if (seen.length > 0) return false
      // A concurrent delivery of the same event fails here on the primary key, rolls back, and is skipped on retry.
      await sql.query(`INSERT INTO ${table} (consumer, event_id, event_type, processed_at) VALUES (?, ${database.dialect.uuid}, ?, ?)`, [
        consumer,
        eventId,
        eventType,
        database.dialect.time(now),
      ])
      return true
    },
  }
}

// Oracle answers column names in upper case.
function lowerKeys(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v])) as Record<string, unknown>
}
