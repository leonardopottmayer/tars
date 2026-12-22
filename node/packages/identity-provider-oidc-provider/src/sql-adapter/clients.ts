import type { AdapterPayload } from 'oidc-provider'
import { column, flag, optional, split, type SqlRunner } from './runner.js'

// A registered client keeps what spec/identity-provider.md gives a client, the columns of tars_idp_client, as in Tars for
// .NET. Display-only metadata outside them (contacts, policy_uri, …) is not kept; application_type follows from the
// redirect URIs when the client is read (see identityProvider).
export function sqlClients({ run, at }: SqlRunner, clientTable: string) {
  return {
    async upsert(id: string, m: AdapterPayload) {
      await run(async (sql) => {
        await sql.query(`DELETE FROM ${clientTable} WHERE client_id = ?`, [id])
        await sql.query(
          `INSERT INTO ${clientTable} (client_id, source, client_secret_hash, token_endpoint_auth_method, client_name, client_uri, logo_uri, redirect_uris, grant_types, scopes, jwks, jwks_uri, tls_client_auth_subject_dn, require_pushed_authorization_requests, dpop_bound_access_tokens, first_party, created_at) VALUES (?, 'Registered', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '0', ?)`,
          [
            id, m.client_secret ?? null, m.token_endpoint_auth_method ?? 'client_secret_basic', m.client_name ?? null, m.client_uri ?? null, m.logo_uri ?? null,
            (m.redirect_uris ?? []).join(' '), (m.grant_types ?? []).join(' '), m.scope ?? '', m.jwks ? JSON.stringify(m.jwks) : null, m.jwks_uri ?? null,
            m.tls_client_auth_subject_dn ?? null, flag(m.require_pushed_authorization_requests), flag(m.dpop_bound_access_tokens),
            m.client_id_issued_at ? at(Number(m.client_id_issued_at) * 1000) : at(),
          ],
        )
      })
    },
    find: (id: string) =>
      run(async (sql) => {
        const [row] = await sql.query(`SELECT * FROM ${clientTable} WHERE client_id = ?`, [id])
        if (!row) return undefined

        const value = (name: string) => optional(column(row, name))
        const grantTypes = split(column(row, 'grant_types'))
        const secret = value('client_secret_hash')
        const metadata: Record<string, unknown> = {
          client_id: id,
          ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
          token_endpoint_auth_method: value('token_endpoint_auth_method'),
          redirect_uris: split(column(row, 'redirect_uris')),
          grant_types: grantTypes,
          response_types: grantTypes.includes('authorization_code') ? ['code'] : [],
          require_pushed_authorization_requests: Boolean(Number(column(row, 'require_pushed_authorization_requests') ?? 0)),
          dpop_bound_access_tokens: Boolean(Number(column(row, 'dpop_bound_access_tokens') ?? 0)),
        }

        for (const name of ['client_name', 'client_uri', 'logo_uri', 'jwks_uri', 'tls_client_auth_subject_dn']) if (value(name)) metadata[name] = value(name)
        if (value('scopes')) metadata.scope = value('scopes')
        if (value('jwks')) metadata.jwks = JSON.parse(value('jwks')!)

        return metadata as AdapterPayload
      }),
    destroy: (id: string) => run((sql) => sql.query(`DELETE FROM ${clientTable} WHERE client_id = ?`, [id])).then(() => undefined),
  }
}
