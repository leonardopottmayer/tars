import { randomUUID } from 'node:crypto'
import { requireTransaction } from '@leonardopottmayer/tars-data'
import type { WebhookPayloadSerializer, WebhookPublisher } from '@leonardopottmayer/tars-webhooks'
import type { WebhookTables } from './tables.js'

/** Records one message per subscribed endpoint, in the open transaction of the database's unit of work. */
export function sqlWebhookPublisher(
  { database, dialect, unitOfWork, listEndpoints, messageTable }: WebhookTables,
  serializer: WebhookPayloadSerializer,
  now: () => number,
) {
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
  return publisher
}
