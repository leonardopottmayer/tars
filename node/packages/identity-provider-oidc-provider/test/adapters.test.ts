import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pgDatabase } from '@leonardopottmayer/tars-data-sql/pg'
import { nodeSqliteDatabase } from '@leonardopottmayer/tars-data-sql/sqlite'
import pg from 'pg'
import type { AdapterPayload } from 'oidc-provider'
import { afterAll, describe, expect, it } from 'vitest'
import { CONSENT_MODEL, memoryAdapter } from '../src/index.js'
import { sqlAdapter } from '../src/sql.js'

const { POSTGRES_URL } = process.env
const pgPool = POSTGRES_URL ? new pg.Pool({ connectionString: POSTGRES_URL }) : undefined
afterAll(() => pgPool?.end())

const statements = (file: string, schema: string) =>
  readFileSync(new URL(`../../../../spec/sql/${file}`, import.meta.url), 'utf8').replace(/--.*$/gm, '').replaceAll('{schema}', schema).split(';').map((s) => s.trim()).filter(Boolean)

function sqlite(now: () => number) {
  const db = new DatabaseSync(':memory:')
  for (const statement of statements('identity-provider.sqlite.sql', 'main')) db.exec(statement)
  return sqlAdapter(nodeSqliteDatabase(db), { now })
}

async function postgres(now: () => number) {
  const schema = `tars_idp_${crypto.randomUUID().slice(0, 8)}`
  await pgPool!.query(`create schema ${schema}`)
  for (const statement of statements('identity-provider.postgres.sql', schema)) await pgPool!.query(statement)
  return sqlAdapter(pgDatabase(pgPool!), { now, clientTable: `${schema}.tars_idp_client`, consentTable: `${schema}.tars_idp_consent`, artifactTable: `${schema}.tars_idp_artifact` })
}

// The contract oidc-provider expects of an adapter, plus consent revocation, on every adapter Tars ships.
describe.each([
  ['memory', memoryAdapter, false],
  ['sqlite', sqlite, false],
  ['postgres', postgres, !POSTGRES_URL],
] as const)('%s adapter', (_, make, skip) => {
  it.skipIf(skip)('keeps entries by model and id until they expire', async () => {
    let now = Date.now()
    const Adapter = await make(() => now)
    const codes = new Adapter('AuthorizationCode')
    await codes.upsert('c1', { grantId: 'g1', uid: 'u1', userCode: 'BCDFGHJK' }, 60)
    expect(await codes.find('c1')).toMatchObject({ grantId: 'g1' })
    expect(await new Adapter('AccessToken').find('c1')).toBeUndefined()
    expect(await codes.findByUid('u1')).toMatchObject({ grantId: 'g1' })
    expect(await codes.findByUserCode('BCDFGHJK')).toMatchObject({ grantId: 'g1' })

    await codes.upsert('c1', { grantId: 'g1', scope: 'openid' }, 60)
    expect(await codes.find('c1')).toEqual({ grantId: 'g1', scope: 'openid' })

    await codes.consume('c1')
    expect((await codes.find('c1'))?.consumed).toBeTypeOf('number')

    now += 61_000
    expect(await codes.find('c1')).toBeUndefined()
  })

  it.skipIf(skip)('destroys one entry, every entry of a grant, or everything a client has for a user', async () => {
    const Adapter = await make(Date.now)
    const tokens = new Adapter('AccessToken')
    const refresh = new Adapter('RefreshToken')
    await tokens.upsert('a1', { grantId: 'g1' }, 60)
    await refresh.upsert('r1', { grantId: 'g1' }, 60)
    await refresh.upsert('r2', { grantId: 'g2' }, 60)
    await tokens.destroy('a1')
    expect(await tokens.find('a1')).toBeUndefined()
    await refresh.revokeByGrantId('g1')
    expect(await refresh.find('r1')).toBeUndefined()
    expect(await refresh.find('r2')).toBeDefined()

    await refresh.upsert('r3', { accountId: 'user-1', clientId: 'web' }, 60)
    await refresh.upsert('r4', { accountId: 'user-1', clientId: 'other' }, 60)
    await new Adapter('Grant').revokeByAccountAndClient('user-1', 'web')
    expect(await refresh.find('r3')).toBeUndefined()
    expect(await refresh.find('r4')).toBeDefined()
  })

  it.skipIf(skip)('inserts a one-time entry once, finds standing grants and prunes what expired', async () => {
    let now = Date.now()
    const Adapter = await make(() => now)
    const proofs = new Adapter('TarsDpopProof')
    const wins = await Promise.all(Array.from({ length: 10 }, () => proofs.insertOnce('p1', {}, 60)))
    expect(wins.filter(Boolean)).toHaveLength(1)

    const grants = new Adapter('Grant')
    await grants.upsert('g1', { accountId: 'user-1', clientId: 'web' }, 600)
    expect(await grants.existsFor('user-1', 'web')).toBe(true)
    expect(await grants.existsFor('user-1', 'other')).toBe(false)
    expect(await new Adapter('RefreshToken').existsFor('user-1', 'web')).toBe(false)

    now += 61_000
    expect(await proofs.insertOnce('p1', {}, 60), 'an expired entry no longer blocks its id').toBe(true)
    await proofs.upsert('p2', {}, 30)
    now += 31_000
    await grants.prune()
    now -= 31_000
    expect(await proofs.find('p2'), 'pruned, so not found even back in its lifetime').toBeUndefined()
    expect(await grants.existsFor('user-1', 'web')).toBe(true)

    await grants.revokeByAccountAndClient('user-1', 'web')
    expect(await grants.existsFor('user-1', 'web')).toBe(false)
  })

  it.skipIf(skip)('keeps registered clients with no expiry, and consents as their scopes', async () => {
    const Adapter = await make(Date.now)
    const clients = new Adapter('Client')
    const client = {
      client_id: 'c1', client_secret: 'sha256:00', client_secret_expires_at: 0, token_endpoint_auth_method: 'client_secret_basic',
      redirect_uris: ['https://client.example/cb'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      client_name: 'Agent', require_pushed_authorization_requests: false, dpop_bound_access_tokens: true,
    } as AdapterPayload
    await clients.upsert('c1', client)
    expect(await clients.find('c1')).toMatchObject(client)
    await clients.destroy('c1')
    expect(await clients.find('c1')).toBeUndefined()

    const consents = new Adapter(CONSENT_MODEL)
    await consents.upsert('user 1 web', { scopes: ['openid', 'notes:read'] }, 60)
    expect(await consents.find('user 1 web')).toEqual({ scopes: ['openid', 'notes:read'] })
    await consents.destroy('user 1 web')
    expect(await consents.find('user 1 web')).toBeUndefined()
  })
})
