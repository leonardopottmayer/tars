import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { nodeSqliteDatabase } from '@leonardopottmayer/tars-data-sql/sqlite'
import { describe, expect, it } from 'vitest'
import { memoryAdapter } from '../src/index.js'
import { sqlAdapter } from '../src/sql.js'

function sqlite(now: () => number) {
  const db = new DatabaseSync(':memory:')
  const script = readFileSync(new URL('../sql/identity-provider.sqlite.sql', import.meta.url), 'utf8').replace(/--.*$/gm, '').replaceAll('{schema}', 'main')
  for (const statement of script.split(';').map((s) => s.trim()).filter(Boolean)) db.exec(statement)
  return sqlAdapter(nodeSqliteDatabase(db), { now })
}

// The contract oidc-provider expects of an adapter, on every adapter Tars ships.
describe.each([
  ['memory', memoryAdapter],
  ['sqlite', sqlite],
] as const)('%s adapter', (_, make) => {
  it('keeps entries by model and id until they expire', async () => {
    let now = Date.now()
    const Adapter = make(() => now)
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

  it('destroys one entry, or every entry of a grant', async () => {
    const Adapter = make(Date.now)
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
  })
})
