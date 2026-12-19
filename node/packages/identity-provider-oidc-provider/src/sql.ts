import { requireTransaction } from '@leonardopottmayer/tars-data'
import type { SqlDatabase, SqlExecutor } from '@leonardopottmayer/tars-data-sql'
import type { Adapter, AdapterPayload } from 'oidc-provider'

/**
 * panva's adapter over a SQL database: one table (the `sql/identity-provider.*.sql` scripts create it) holds every
 * entry the provider keeps, by model and id: sessions, interactions, grants, codes, tokens, registered clients, consents.
 */
export function sqlAdapter<Tx>(database: SqlDatabase<Tx>, { table = 'tars_identity_provider_entry', now = Date.now } = {}) {
  const { dialect, unitOfWork } = database
  const run = <T>(work: (sql: SqlExecutor) => Promise<T>) => unitOfWork.run(() => work(database.executor(requireTransaction(unitOfWork))))
  const at = () => dialect.time(new Date(now()))
  const select = (sql: SqlExecutor, where: string, params: unknown[]) =>
    sql.query(`SELECT payload FROM ${table} WHERE ${where} AND expires_at > ?`, [...params, at()]).then((rows) =>
      rows.length ? (JSON.parse(String(Object.values(rows[0]!)[0])) as AdapterPayload) : undefined,
    )

  return class SqlAdapter implements Adapter {
    constructor(readonly name: string) {}

    upsert(id: string, payload: AdapterPayload, expiresIn: number) {
      return run(async (sql) => {
        await sql.query(`DELETE FROM ${table} WHERE model = ? AND id = ?`, [this.name, id])
        await sql.query(`INSERT INTO ${table} (model, id, payload, grant_id, user_code, uid, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [
          this.name, id, JSON.stringify(payload), payload.grantId ?? null, payload.userCode ?? null, payload.uid ?? null,
          dialect.time(new Date(now() + expiresIn * 1000)),
        ])
      })
    }
    find = (id: string) => run((sql) => select(sql, 'model = ? AND id = ?', [this.name, id]))
    findByUid = (uid: string) => run((sql) => select(sql, 'model = ? AND uid = ?', [this.name, uid]))
    findByUserCode = (userCode: string) => run((sql) => select(sql, 'model = ? AND user_code = ?', [this.name, userCode]))
    consume(id: string) {
      return run(async (sql) => {
        const payload = await select(sql, 'model = ? AND id = ?', [this.name, id])
        if (!payload) return
        payload.consumed = Math.floor(now() / 1000)
        await sql.query(`UPDATE ${table} SET payload = ? WHERE model = ? AND id = ?`, [JSON.stringify(payload), this.name, id])
      })
    }
    destroy = (id: string) => run((sql) => sql.query(`DELETE FROM ${table} WHERE model = ? AND id = ?`, [this.name, id])).then(() => undefined)
    revokeByGrantId = (grantId: string) => run((sql) => sql.query(`DELETE FROM ${table} WHERE grant_id = ?`, [grantId])).then(() => undefined)
  }
}
