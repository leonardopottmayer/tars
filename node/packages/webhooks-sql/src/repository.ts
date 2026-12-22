import type { WebhookRepository } from './models.js'
import { ENDPOINT_COLUMNS, MESSAGE_COLUMNS, toEndpoint, toMessage } from './rows.js'
import type { WebhookTables } from './tables.js'

/** The endpoints and messages, for the application's screens and its API. */
export function sqlWebhookRepository({ dialect, run, time, listEndpoints, endpointTable, messageTable }: WebhookTables, now: () => number) {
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
  return repository
}
