import type { SqlExecutor } from '@leonardopottmayer/tars-data-sql'
import { type AdapterPayload, errors } from 'oidc-provider'
import { column, type SqlRunner } from './runner.js'

/** Everything panva keeps but clients and consents (sessions, interactions, grants, codes, tokens), one row each. */
export function sqlArtifacts({ dialect, run, at }: SqlRunner, artifactTable: string, now: () => number) {
  const kindOf = (model: string) => model.replace(/(?<!^)[A-Z]/g, (c) => `_${c}`).toLowerCase()
  return (model: string) => {
    const kind = kindOf(model)
    const select = (sql: SqlExecutor, where: string, params: unknown[]) =>
      sql
        .query(`SELECT payload FROM ${artifactTable} WHERE kind = ? AND ${where} AND status <> 'revoked' AND (expires_at IS NULL OR expires_at > ?)`, [kind, ...params, at()])
        .then((rows) => (rows.length ? (JSON.parse(String(column(rows[0], 'payload'))) as AdapterPayload) : undefined))

    const insert = (sql: SqlExecutor, id: string, payload: AdapterPayload, expiresIn: number | undefined, suffix = '') =>
      sql.query(
        `INSERT INTO ${artifactTable} (id, kind, grant_id, client_id, subject, status, user_code, uid, created_at, expires_at, consumed_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${suffix}`,
        [
          id, kind, payload.grantId ?? null, payload.clientId ?? null, payload.accountId ?? null, payload.consumed ? 'redeemed' : 'valid',
          payload.userCode ?? null, payload.uid ?? null, at(), expiresIn ? at(now() + expiresIn * 1000) : null,
          payload.consumed ? at(payload.consumed * 1000) : null, JSON.stringify(payload),
        ],
      )

    return {
      async upsert(id: string, payload: AdapterPayload, expiresIn?: number) {
        await run(async (sql) => {
          await sql.query(`DELETE FROM ${artifactTable} WHERE id = ?`, [id])
          await insert(sql, id, payload, expiresIn)
        })
      },
      // The primary key decides: of racing inserts, one returns its row. PostgreSQL and SQLite, the dialects of the DDL.
      insertOnce: (id: string, payload: AdapterPayload, expiresIn: number) =>
        run(async (sql) => {
          await sql.query(`DELETE FROM ${artifactTable} WHERE id = ? AND expires_at <= ?`, [id, at()])
          return (await insert(sql, id, payload, expiresIn, ' ON CONFLICT (id) DO NOTHING RETURNING id')).length === 1
        }),
      existsFor: (accountId: string, clientId: string) =>
        run(async (sql) =>
          (await sql.query(
            `SELECT id FROM ${artifactTable} WHERE kind = ? AND subject = ? AND client_id = ? AND status <> 'revoked' AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`,
            [kind, accountId, clientId, at()],
          )).length === 1,
        ),
      find: (id: string) => run((sql) => select(sql, 'id = ?', [id])),
      findByUid: (uid: string) => run((sql) => select(sql, 'uid = ?', [uid])),
      findByUserCode: (userCode: string) => run((sql) => select(sql, 'user_code = ?', [userCode])),
      // panva checks `consumed` on what it read before and ignores what this returns, so two redemptions of one code
      // would both pass: the row is locked, and one locked by another redemption or already redeemed is refused.
      consume: (id: string) =>
        run(async (sql) => {
          const [row] = await sql.query(
            dialect.select({ columns: 'payload', table: artifactTable, where: "kind = ? AND id = ? AND status = 'valid'", order: 'id', limit: 1, lock: true }),
            [kind, id],
          )

          if (!row) throw new errors.InvalidGrant(`${model} already consumed`)

          const payload = JSON.parse(String(column(row, 'payload'))) as AdapterPayload
          payload.consumed = Math.floor(now() / 1000)
          await sql.query(`UPDATE ${artifactTable} SET status = 'redeemed', consumed_at = ?, payload = ? WHERE id = ?`, [at(), JSON.stringify(payload), id])
        }),
      destroy: (id: string) => run((sql) => sql.query(`DELETE FROM ${artifactTable} WHERE kind = ? AND id = ?`, [kind, id])).then(() => undefined),
      revokeByGrantId: (grantId: string) =>
        run((sql) => sql.query(`UPDATE ${artifactTable} SET status = 'revoked' WHERE grant_id = ?`, [grantId])).then(() => undefined),
      revokeByAccountAndClient: (accountId: string, clientId: string) =>
        run((sql) => sql.query(`UPDATE ${artifactTable} SET status = 'revoked' WHERE subject = ? AND client_id = ?`, [accountId, clientId])).then(() => undefined),
      prune: () => run((sql) => sql.query(`DELETE FROM ${artifactTable} WHERE expires_at <= ?`, [at()])).then(() => undefined),
    }
  }
}
