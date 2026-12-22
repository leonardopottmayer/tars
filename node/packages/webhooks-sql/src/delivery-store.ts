import type { WebhookDelivery, WebhookDeliveryStore } from '@leonardopottmayer/tars-webhooks'
import { ENDPOINT_COLUMNS, lowerKeys, toEndpoint } from './rows.js'
import type { WebhookTables } from './tables.js'

/** Where `webhookDispatcher` claims due messages, records what happened to them and purges the delivered ones. */
export function sqlWebhookDeliveryStore({ dialect, run, time, inList, endpointTable, messageTable }: WebhookTables) {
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
  return deliveryStore
}
