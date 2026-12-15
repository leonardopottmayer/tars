import { memoryCache } from '@leonardopottmayer/tars-caching'
import { runWithTenant } from '@leonardopottmayer/tars-multitenancy'
import { runWithUser, userFromClaims } from '@leonardopottmayer/tars-user-context'
import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { fingerprint, idempotency, isKept, parseKey, storageKey, type IdempotentRequest } from '../src/index.js'

type Expect = string | { error: string }
const v = vectors<{
  fingerprints: { method: string; target: string; body: string; fingerprint: string }[]
  storageKeys: { tenant: string | null; subject: string | null; key: string; storageKey: string }[]
  headers: { header: string; expect: { key?: string; error?: string } }[]
  outcomes: { required: boolean; header: string | null; stored: { state: string; sameRequest: boolean } | null; expect: Expect }[]
  kept: { status: number; kept: boolean }[]
}>('idempotency')

describe('spec/conformance/idempotency.json', () => {
  it.each(v.fingerprints)('fingerprint of $method $target', (c) => expect(fingerprint(c.method, c.target, c.body)).toBe(c.fingerprint))
  it.each(v.storageKeys)('storage key $storageKey', (c) => expect(storageKey(c.tenant ?? undefined, c.subject ?? undefined, c.key)).toBe(c.storageKey))
  it.each(v.headers)('header %#', (c) => expect(parseKey(c.header)).toBe(c.expect.key))
  it.each(v.kept)('status $status kept: $kept', (c) => expect(isKept(c.status)).toBe(c.kept))

  it.each(v.outcomes)('outcome %#', async (c) => {
    const cache = memoryCache()
    const request: IdempotentRequest = { method: 'POST', target: '/orders', body: '{}', header: c.header ?? undefined, required: c.required }
    if (c.stored) {
      const print = c.stored.sameRequest ? fingerprint('POST', '/orders', '{}') : 'another'
      const record = c.stored.state === 'completed' ? { fingerprint: print, status: 201, body: Buffer.from('kept').toString('base64') } : { fingerprint: print }
      await cache.set(storageKey(undefined, undefined, 'k1'), record)
    }
    const outcome = await idempotency({ cache })
      .begin(request)
      .then(
        (decision) => decision.action,
        (error: { code: string }) => ({ error: error.code }),
      )
    expect(outcome).toEqual(c.expect)
  })
})

describe('idempotency', () => {
  const request = (header = 'k1', body = '{}'): IdempotentRequest => ({ method: 'POST', target: '/orders', body, header, required: true })

  it('keeps a kept answer for the retry, and releases the key after a failure', async () => {
    const cache = memoryCache()
    const engine = idempotency({ cache })
    const first = await engine.begin(request())
    if (first.action !== 'run') throw new Error(first.action)
    await first.finish({ status: 201, contentType: 'application/json', location: '/orders/1', body: Buffer.from('{"id":1}') })
    expect(await engine.begin(request())).toEqual({
      action: 'replay',
      response: { status: 201, contentType: 'application/json', location: '/orders/1', body: Buffer.from('{"id":1}') },
    })

    const failed = await engine.begin(request('k2'))
    if (failed.action !== 'run') throw new Error(failed.action)
    await failed.finish({ status: 503, body: new Uint8Array() })
    expect((await engine.begin(request('k2'))).action).toBe('run')
  })

  it('scopes keys to the tenant and the user', async () => {
    const cache = memoryCache()
    const engine = idempotency({ cache })
    const as = (sub: string, tenant: string) => runWithTenant(tenant, () => runWithUser(userFromClaims({ sub, client_id: 'web' }), () => engine.begin(request())))
    expect((await as('ana', 'acme')).action).toBe('run')
    expect((await as('bia', 'acme')).action).toBe('run')
    expect((await as('ana', 'globex')).action).toBe('run')
    expect(await cache.has(storageKey('acme', 'ana', 'k1'))).toBe(true)
  })

  it('reads a record written by .NET, where an unanswered claim has status null', async () => {
    const cache = memoryCache()
    await cache.set(storageKey(undefined, undefined, 'k1'), { fingerprint: fingerprint('POST', '/orders', '{}'), status: null, body: null })
    await expect(idempotency({ cache }).begin(request())).rejects.toMatchObject({ code: 'Tars.IdempotencyInProgress', status: 409 })
  })

  it('refuses windows that are not positive', () => {
    expect(() => idempotency({ cache: memoryCache(), retentionMs: 0 })).toThrow(/positive/)
  })
})
