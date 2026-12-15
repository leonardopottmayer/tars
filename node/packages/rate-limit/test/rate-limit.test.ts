import { memoryCache } from '@leonardopottmayer/tars-caching'
import { runWithUser, userFromClaims } from '@leonardopottmayer/tars-user-context'
import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { counterKey, isValidPolicyName, partition, RateLimitedError, rateLimits, reset, windowStart } from '../src/index.js'

const v = vectors<{
  windows: { nowMs: number; window: number; windowStart: number; reset: number }[]
  partitions: { tenant: string | null; subject: string | null; ip: string | null; partition: string }[]
  counterKeys: { policy: string; partition: string; windowStart: number; counterKey: string }[]
  headers: {
    policy: string
    quota: number
    window: number
    count: number
    nowMs: number
    expect: { rateLimitPolicy: string; rateLimit: string; limited: boolean; retryAfter?: number }
  }[]
  policyNames: { name: string; valid: boolean }[]
}>('rate-limits')

/** Counts `count` requests and returns the last answer's fields, or the refusal's. */
async function last(engine: ReturnType<typeof rateLimits>, policy: string, count: number, caller = { address: '203.0.113.7' }) {
  let outcome: { limited: boolean; headers: Record<string, string> } = { limited: false, headers: {} }
  for (let i = 0; i < count; i++)
    outcome = await engine.hit(policy, caller).then(
      (headers) => ({ limited: false, headers }),
      (error: RateLimitedError) => ({ limited: true, headers: error.headers }),
    )
  return outcome
}

describe('spec/conformance/rate-limits.json', () => {
  it.each(v.windows)('window of $nowMs over $window s', (c) => {
    expect(windowStart(c.nowMs, c.window)).toBe(c.windowStart)
    expect(reset(c.nowMs, c.window)).toBe(c.reset)
  })
  it.each(v.partitions)('partition $partition', (c) => expect(partition(c.tenant ?? undefined, c.subject ?? undefined, c.ip ?? undefined)).toBe(c.partition))
  it.each(v.counterKeys)('counter key $counterKey', (c) => expect(counterKey(c.policy, c.partition, c.windowStart)).toBe(c.counterKey))
  it.each(v.policyNames)('policy name "$name" valid: $valid', (c) => expect(isValidPolicyName(c.name)).toBe(c.valid))

  it.each(v.headers)('fields of request $count of $quota', async (c) => {
    const engine = rateLimits({ cache: memoryCache(), policies: { [c.policy]: { quota: c.quota, window: c.window } }, now: () => c.nowMs })
    const { limited, headers } = await last(engine, c.policy, c.count)
    expect(limited).toBe(c.expect.limited)
    expect(headers['RateLimit-Policy']).toBe(c.expect.rateLimitPolicy)
    expect(headers['RateLimit']).toBe(c.expect.rateLimit)
    expect(headers['Retry-After']).toBe(c.expect.retryAfter === undefined ? undefined : String(c.expect.retryAfter))
  })
})

describe('rateLimits', () => {
  const policies = { default: { quota: 1, window: 60 } }

  it('counts callers apart, and starts over in a new window', async () => {
    let now = 1_000_000
    const engine = rateLimits({ cache: memoryCache(), policies, now: () => now })
    const as = (sub: string) => <T>(fn: () => T) => runWithUser(userFromClaims({ sub }), fn)

    expect((await as('ana')(() => last(engine, 'default', 2))).limited).toBe(true)
    expect((await as('bia')(() => last(engine, 'default', 1))).limited).toBe(false)
    expect((await last(engine, 'default', 1)).limited).toBe(false)
    expect((await last(engine, 'default', 1, { address: '198.51.100.1' })).limited).toBe(false)
    now = 1_020_000
    expect((await as('ana')(() => last(engine, 'default', 1))).limited).toBe(false)
  })

  it('takes a partition of its own', async () => {
    const engine = rateLimits({ cache: memoryCache(), policies })
    await engine.hit('default', { partition: 'everyone', address: 'a' })
    await expect(engine.hit('default', { partition: 'everyone', address: 'b' })).rejects.toBeInstanceOf(RateLimitedError)
  })

  it('lets requests through without fields when the counter cannot be reached', async () => {
    const errors: unknown[] = []
    const cache = { ...memoryCache(), increment: () => Promise.reject(new Error('cache down')) }
    const engine = rateLimits({ cache, policies, onError: (e) => errors.push(e) })
    for (let i = 0; i < 3; i++) expect(await engine.hit('default', {})).toEqual({})
    expect(errors).toHaveLength(3)
  })

  it('refuses invalid and unknown policies', async () => {
    expect(() => rateLimits({ cache: memoryCache(), policies: { Login: { quota: 1, window: 60 } } })).toThrow(RangeError)
    expect(() => rateLimits({ cache: memoryCache(), policies: { login: { quota: 0, window: 60 } } })).toThrow(RangeError)
    await expect(rateLimits({ cache: memoryCache(), policies }).hit('missing', {})).rejects.toThrow(/'missing'/)
  })
})
