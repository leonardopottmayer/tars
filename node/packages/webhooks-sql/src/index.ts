import { randomUUID } from 'node:crypto'
import { requireTransaction } from '@leonardopottmayer/tars-data'
import type { SqlDatabase, SqlExecutor } from '@leonardopottmayer/tars-data-sql'
import type {
  WebhookDelivery,
  WebhookDeliveryStore,
  WebhookPayloadSerializer,
  WebhookPublisher,
  WebhookScheme,
} from '@leonardopottmayer/tars-webhooks'
import { jsonWebhookPayload } from '@leonardopottmayer/tars-webhooks'

/** An endpoint other systems registered: where webhooks go, which event types, and how they are signed. */
export interface WebhookEndpoint {
  id: string
  /** Whose endpoint this is (a tenant, a user); undefined when the application has one set. */
  owner?: string
  url: string
  scheme: WebhookScheme
  /** The event types it receives; empty receives every type. */
  eventTypes: string[]
  /** The signing secret, protected with `protectionContext(id)`. */
  protectedSecret: string
  /** RFC 9421 only. */
  keyId?: string
  /** RFC 9421 only. */
  algorithm?: string
  createdAt: Date
  /** When it was disabled (410 Gone, 5 days failing, or by hand); undefined while enabled. */
  disabledAt?: Date
  /** When its current run of failures began. */
  failingSince?: Date
}

export type WebhookMessageStatus = 'pending' | 'delivered' | 'failed'

/** One event to one endpoint, and how its delivery went. */
export interface WebhookMessage {
  id: string
  endpointId: string
  webhookId: string
  eventType: string
  status: WebhookMessageStatus
  attempts: number
  createdAt: Date
  nextAttemptAt?: Date
  deliveredAt?: Date
  lastStatusCode?: number
  lastError?: string
}

/** The endpoints and messages, for the application's screens and its API. */
export interface WebhookRepository {
  addEndpoint(endpoint: WebhookEndpoint): Promise<void>
  findEndpoint(id: string): Promise<WebhookEndpoint | undefined>
  /** The endpoints of `owner` (those without an owner when undefined). */
  listEndpoints(owner?: string): Promise<WebhookEndpoint[]>
  /** Saves every field but `id` and `createdAt`: url, types, secret, disabling and enabling. */
  updateEndpoint(endpoint: WebhookEndpoint): Promise<void>
  /** Removes the endpoint and its messages. */
  removeEndpoint(id: string): Promise<void>
  /** The endpoint's latest messages, newest first. */
  listMessages(endpointId: string, limit?: number): Promise<WebhookMessage[]>
  /** Sends a message again by hand: same `webhook-id`, pending now, attempts from zero. */
  resend(messageId: string): Promise<void>
}

export interface SqlWebhookOptions {
  /** Default `tars_webhook_endpoint`; with its schema when it has one. */
  endpointTable?: string
  /** Default `tars_webhook_message`. */
  messageTable?: string
  /** Default spec/webhooks.md's payload. */
  serializer?: WebhookPayloadSerializer
  now?: () => number
}

export interface SqlWebhooks {
  repository: WebhookRepository
  /** Records messages in the open transaction of the database's unit of work; throws outside one. */
  publisher: WebhookPublisher
  /** For `webhookDispatcher`. */
  deliveryStore: WebhookDeliveryStore
}

const ENDPOINT_COLUMNS = 'id, owner, url, scheme, event_types, protected_secret, key_id, algorithm, created_at, disabled_at, failing_since'
const MESSAGE_COLUMNS = 'id, endpoint_id, webhook_id, event_type, status, attempts, created_at, next_attempt_at, delivered_at, last_status_code, last_error'

/** The webhook tables (the `sql/webhooks.*.sql` scripts create them), with the names Tars for .NET uses. */
export function sqlWebhooks<Tx>(
  database: SqlDatabase<Tx>,
  { endpointTable = 'tars_webhook_endpoint', messageTable = 'tars_webhook_message', serializer = jsonWebhookPayload, now = Date.now }: SqlWebhookOptions = {},
): SqlWebhooks {
  const { dialect, unitOfWork } = database
  const run = <T>(work: (sql: SqlExecutor) => Promise<T>) => unitOfWork.run(() => work(database.executor(requireTransaction(unitOfWork))))
  const time = (d: Date | undefined) => (d ? dialect.time(d) : null)
  const inList = (ids: readonly unknown[]) => ids.map(() => dialect.uuid).join(', ')
  const ownerIs = (owner: string | undefined): [string, unknown[]] => (owner === undefined ? ['owner IS NULL', []] : ['owner = ?', [owner]])

  const listEndpoints = (sql: SqlExecutor, owner: string | undefined) => {
    const [where, params] = ownerIs(owner)
    return sql.query(`SELECT ${ENDPOINT_COLUMNS} FROM ${endpointTable} WHERE ${where} ORDER BY created_at`, params).then((r) => r.map(toEndpoint))
  }

  const repository: WebhookRepository = {
    addEndpoint: (e) =>
      run((sql) =>
        sql.query(`INSERT INTO ${endpointTable} (${ENDPOINT_COLUMNS}) VALUES (${dialect.uuid}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          e.id, e.owner ?? null, e.url, e.scheme, e.eventTypes.join(' '), e.protectedSecret, e.keyId ?? null, e.algorithm ?? null,
          dialect.time(e.createdAt), time(e.disabledAt), time(e.failingSince),
        ]),
      ).then(() => undefined),
    findEndpoint: (id) =>
      run((sql) => sql.query(`SELECT ${ENDPOINT_COLUMNS} FROM ${endpointTable} WHERE id = ${dialect.uuid}`, [id])).then((r) =>
        r[0] ? toEndpoint(r[0]) : undefined,
      ),
    listEndpoints: (owner) => run((sql) => listEndpoints(sql, owner)),
    updateEndpoint: (e) =>
      run((sql) =>
        sql.query(
          `UPDATE ${endpointTable} SET owner = ?, url = ?, scheme = ?, event_types = ?, protected_secret = ?, key_id = ?, algorithm = ?, disabled_at = ?, failing_since = ? WHERE id = ${dialect.uuid}`,
          [e.owner ?? null, e.url, e.scheme, e.eventTypes.join(' '), e.protectedSecret, e.keyId ?? null, e.algorithm ?? null, time(e.disabledAt), time(e.failingSince), e.id],
        ),
      ).then(() => undefined),
    removeEndpoint: (id) =>
      run(async (sql) => {
        // Not every database enforces the cascade (SQLite needs a pragma).
        await sql.query(`DELETE FROM ${messageTable} WHERE endpoint_id = ${dialect.uuid}`, [id])
        await sql.query(`DELETE FROM ${endpointTable} WHERE id = ${dialect.uuid}`, [id])
      }),
    listMessages: (endpointId, limit = 50) =>
      run((sql) =>
        sql.query(
          dialect.select({ columns: MESSAGE_COLUMNS, table: messageTable, where: `endpoint_id = ${dialect.uuid}`, order: 'created_at DESC, id DESC', limit }),
          [endpointId],
        ),
      ).then((r) => r.map(toMessage)),
    resend: (messageId) =>
      run((sql) =>
        sql.query(
          `UPDATE ${messageTable} SET status = 'pending', attempts = 0, next_attempt_at = ?, delivered_at = NULL WHERE id = ${dialect.uuid}`,
          [dialect.time(new Date(now())), messageId],
        ),
      ).then(() => undefined),
  }

  const publisher: WebhookPublisher = {
    async publish(event, owner) {
      const sql = database.executor(requireTransaction(unitOfWork))
      // ponytail: subscriptions are filtered in memory; an index on the types when an owner has thousands of endpoints.
      const endpoints = (await listEndpoints(sql, owner)).filter(
        (e) => !e.disabledAt && (e.eventTypes.length === 0 || e.eventTypes.includes(event.type)),
      )
      if (endpoints.length === 0) return
      const body = Buffer.from(serializer(event))
      const at = dialect.time(new Date(now()))
      for (const e of endpoints)
        await sql.query(
          `INSERT INTO ${messageTable} (id, endpoint_id, webhook_id, event_type, body, status, attempts, created_at, next_attempt_at) VALUES (${dialect.uuid}, ${dialect.uuid}, ${dialect.uuid}, ?, ?, 'pending', 0, ?, ?)`,
          [randomUUID(), e.id, event.id, event.type, body, at, at],
        )
    },
  }

  const deliveryStore: WebhookDeliveryStore = {
    lease: (leaseNow, until, batchSize) =>
      run(async (sql) => {
        const due = {
          columns: 'id, endpoint_id, webhook_id, body, attempts',
          table: messageTable,
          where: `status = 'pending' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?`,
          order: 'next_attempt_at, id',
          limit: batchSize,
          lock: true,
        }
        let rows: Record<string, unknown>[]
        if (dialect.claim) rows = (await sql.query(dialect.claim({ ...due, set: 'next_attempt_at = ?' }), [dialect.time(leaseNow), dialect.time(until)])).map(lowerKeys)
        else {
          rows = (await sql.query(dialect.select(due), [dialect.time(leaseNow)])).map(lowerKeys)
          if (rows.length > 0)
            await sql.query(`UPDATE ${messageTable} SET next_attempt_at = ? WHERE id IN (${inList(rows)})`, [dialect.time(until), ...rows.map((r) => r.id)])
        }
        if (rows.length === 0) return []
        const endpointIds = [...new Set(rows.map((r) => String(r.endpoint_id)))]
        const endpoints = new Map(
          (await sql.query(`SELECT ${ENDPOINT_COLUMNS} FROM ${endpointTable} WHERE id IN (${inList(endpointIds)})`, endpointIds))
            .map(toEndpoint)
            .map((e) => [e.id, e]),
        )
        return rows.map((r): WebhookDelivery => {
          const e = endpoints.get(String(r.endpoint_id).toLowerCase())!
          return {
            messageId: String(r.id).toLowerCase(),
            webhookId: String(r.webhook_id).toLowerCase(),
            body: new Uint8Array(r.body as Uint8Array),
            attempts: Number(r.attempts),
            endpoint: {
              id: e.id,
              url: e.url,
              scheme: e.scheme,
              protectedSecret: e.protectedSecret,
              ...(e.keyId && { keyId: e.keyId }),
              ...(e.algorithm && { algorithm: e.algorithm }),
              disabled: e.disabledAt !== undefined,
              ...(e.failingSince && { failingSince: e.failingSince }),
            },
          }
        })
      }),

    record: (results) =>
      run(async (sql) => {
        // Endpoint state follows the attempts in the order they ended.
        for (const r of [...results].sort((a, b) => a.at.getTime() - b.at.getTime())) {
          const status = r.delivered ? 'delivered' : r.nextAttemptAt ? 'pending' : 'failed'
          await sql.query(
            `UPDATE ${messageTable} SET attempts = attempts + 1, status = ?, last_status_code = ?, last_error = ?, next_attempt_at = ?, delivered_at = ? WHERE id = ${dialect.uuid}`,
            [status, r.status ?? null, r.error?.slice(0, 2000) ?? null, time(r.nextAttemptAt), r.delivered ? dialect.time(r.at) : null, r.messageId],
          )
          const at = dialect.time(r.at)
          await sql.query(
            r.delivered
              ? `UPDATE ${endpointTable} SET failing_since = NULL WHERE id = ${dialect.uuid}`
              : `UPDATE ${endpointTable} SET failing_since = COALESCE(failing_since, ?)${r.disableEndpoint ? ', disabled_at = COALESCE(disabled_at, ?)' : ''} WHERE id = ${dialect.uuid}`,
            r.delivered ? [r.endpointId] : [at, ...(r.disableEndpoint ? [at] : []), r.endpointId],
          )
        }
      }),

    purge: (deliveredBefore, batchSize) =>
      run(async (sql) => {
        const select = dialect.select({
          columns: 'id',
          table: messageTable,
          where: `status = 'delivered' AND delivered_at < ?`,
          order: 'delivered_at, id',
          limit: batchSize,
        })
        const ids = (await sql.query(select, [dialect.time(deliveredBefore)])).map((r) => lowerKeys(r).id)
        if (ids.length > 0) await sql.query(`DELETE FROM ${messageTable} WHERE id IN (${inList(ids)})`, ids)
        return ids.length
      }),
  }

  return { repository, publisher, deliveryStore }
}

const date = (v: unknown) => (v == null ? undefined : new Date(v as string | Date))

function toEndpoint(raw: Record<string, unknown>): WebhookEndpoint {
  const r = lowerKeys(raw)
  const types = String(r.event_types ?? '').split(' ').filter(Boolean)
  return {
    id: String(r.id).toLowerCase(),
    ...(r.owner != null && { owner: String(r.owner) }),
    url: String(r.url),
    scheme: String(r.scheme) as WebhookScheme,
    eventTypes: types,
    protectedSecret: String(r.protected_secret),
    ...(r.key_id != null && { keyId: String(r.key_id) }),
    ...(r.algorithm != null && { algorithm: String(r.algorithm) }),
    createdAt: date(r.created_at)!,
    ...(r.disabled_at != null && { disabledAt: date(r.disabled_at) }),
    ...(r.failing_since != null && { failingSince: date(r.failing_since) }),
  }
}

function toMessage(raw: Record<string, unknown>): WebhookMessage {
  const r = lowerKeys(raw)
  return {
    id: String(r.id).toLowerCase(),
    endpointId: String(r.endpoint_id).toLowerCase(),
    webhookId: String(r.webhook_id).toLowerCase(),
    eventType: String(r.event_type),
    status: String(r.status) as WebhookMessageStatus,
    attempts: Number(r.attempts),
    createdAt: date(r.created_at)!,
    ...(r.next_attempt_at != null && { nextAttemptAt: date(r.next_attempt_at) }),
    ...(r.delivered_at != null && { deliveredAt: date(r.delivered_at) }),
    ...(r.last_status_code != null && { lastStatusCode: Number(r.last_status_code) }),
    ...(r.last_error != null && { lastError: String(r.last_error) }),
  }
}

// Oracle answers column names in upper case.
function lowerKeys(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v])) as Record<string, unknown>
}
