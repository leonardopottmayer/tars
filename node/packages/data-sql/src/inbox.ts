import { type InboxStore, requireTransaction } from '@leonardopottmayer/tars-data'
import type { SqlDatabase, SqlStoreOptions } from './database.js'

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
