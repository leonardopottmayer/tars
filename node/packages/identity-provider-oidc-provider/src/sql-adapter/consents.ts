import type { AdapterPayload } from 'oidc-provider'
import { column, split, type SqlRunner } from './runner.js'

// A consent's id is `{subject} {client_id}` (the client id has no spaces); its payload holds the scopes.
export function sqlConsents({ run, at }: SqlRunner, consentTable: string) {
  return {
    async upsert(id: string, payload: AdapterPayload) {
      const [subject, clientId] = [id.slice(0, id.lastIndexOf(' ')), id.slice(id.lastIndexOf(' ') + 1)]
      await run(async (sql) => {
        await sql.query(`DELETE FROM ${consentTable} WHERE subject = ? AND client_id = ?`, [subject, clientId])
        await sql.query(`INSERT INTO ${consentTable} (subject, client_id, scopes, granted_at) VALUES (?, ?, ?, ?)`, [subject, clientId, ((payload.scopes as string[] | undefined) ?? []).join(' '), at()])
      })
    },
    find: (id: string) =>
      run(async (sql) => {
        const [subject, clientId] = [id.slice(0, id.lastIndexOf(' ')), id.slice(id.lastIndexOf(' ') + 1)]
        const [row] = await sql.query(`SELECT scopes FROM ${consentTable} WHERE subject = ? AND client_id = ?`, [subject, clientId])
        return row ? ({ scopes: split(column(row, 'scopes')) } as AdapterPayload) : undefined
      }),
    destroy: (id: string) =>
      run((sql) => sql.query(`DELETE FROM ${consentTable} WHERE subject = ? AND client_id = ?`, [id.slice(0, id.lastIndexOf(' ')), id.slice(id.lastIndexOf(' ') + 1)])).then(
        () => undefined,
      ),
  }
}
