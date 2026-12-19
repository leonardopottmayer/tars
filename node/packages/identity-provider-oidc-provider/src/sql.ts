import { requireTransaction } from '@leonardopottmayer/tars-data'
import type { SqlDatabase, SqlExecutor } from '@leonardopottmayer/tars-data-sql'
import { type Adapter, type AdapterPayload, errors } from 'oidc-provider'
import { CONSENT_MODEL, type TarsAdapter } from './index.js'

export interface SqlAdapterOptions {
  /** The tables, with their schema when it isn't the connection's default. */
  clientTable?: string
  consentTable?: string
  artifactTable?: string
  now?: () => number
}

/**
 * panva's adapter on the tables of Tars for .NET's identity provider (`sql/identity-provider.*.sql`, the same as
 * Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore's): registered clients in `tars_idp_client`, consents in
 * `tars_idp_consent`, and everything else panva keeps (sessions, interactions, grants, codes, tokens) in
 * `tars_idp_artifact`, with panva's JSON in `payload`. A code or a token is read only by the engine that wrote it.
 */
export function sqlAdapter<Tx>(database: SqlDatabase<Tx>, options: SqlAdapterOptions = {}) {
  const { clientTable = 'tars_idp_client', consentTable = 'tars_idp_consent', artifactTable = 'tars_idp_artifact', now = Date.now } = options
  const { dialect, unitOfWork } = database
  const run = <T>(work: (sql: SqlExecutor) => Promise<T>) => unitOfWork.run(() => work(database.executor(requireTransaction(unitOfWork))))
  const at = (ms = now()) => dialect.time(new Date(ms))
  // Oracle answers in upper case.
  const column = (row: Record<string, unknown> | undefined, name: string) => row?.[name] ?? row?.[name.toUpperCase()]
  // Text, which PostgreSQL reads as a boolean and SQLite stores as an integer.
  const flag = (value: unknown) => (value ? '1' : '0')
  const kindOf = (model: string) => model.replace(/(?<!^)[A-Z]/g, (c) => `_${c}`).toLowerCase()
  const split = (value: unknown) => String(value ?? '').split(' ').filter(Boolean)
  const optional = (value: unknown) => (value === null || value === undefined ? undefined : String(value))

  const artifacts = (model: string) => {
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

  // A registered client keeps what spec/identity-provider.md gives a client, the columns of tars_idp_client, as in Tars for
  // .NET. Display-only metadata outside them (contacts, policy_uri, …) is not kept; application_type follows from the
  // redirect URIs when the client is read (see identityProvider).
  const clients = {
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

  // A consent's id is `{subject} {client_id}` (the client id has no spaces); its payload holds the scopes.
  const consents = {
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

  const none = async () => undefined
  return class SqlAdapter implements TarsAdapter {
    readonly name: string
    readonly upsert: Adapter['upsert']
    readonly find: Adapter['find']
    readonly findByUid: Adapter['findByUid']
    readonly findByUserCode: Adapter['findByUserCode']
    readonly consume: Adapter['consume']
    readonly destroy: Adapter['destroy']
    readonly revokeByGrantId: Adapter['revokeByGrantId']
    readonly revokeByAccountAndClient: TarsAdapter['revokeByAccountAndClient']
    readonly insertOnce: TarsAdapter['insertOnce']
    readonly existsFor: TarsAdapter['existsFor']
    readonly prune: TarsAdapter['prune']

    constructor(name: string) {
      this.name = name
      const target = name === 'Client' ? clients : name === CONSENT_MODEL ? consents : artifacts(name)
      const artifact = artifacts(name)
      this.upsert = (id, payload, expiresIn) => target.upsert(id, payload, expiresIn)
      this.find = (id) => target.find(id)
      this.destroy = (id) => target.destroy(id)
      this.findByUid = 'findByUid' in target ? target.findByUid : none
      this.findByUserCode = 'findByUserCode' in target ? target.findByUserCode : none
      this.consume = 'consume' in target ? target.consume : none
      this.revokeByGrantId = artifact.revokeByGrantId
      this.revokeByAccountAndClient = artifact.revokeByAccountAndClient
      this.insertOnce = artifact.insertOnce
      this.existsFor = artifact.existsFor
      this.prune = artifact.prune
    }
  }
}
