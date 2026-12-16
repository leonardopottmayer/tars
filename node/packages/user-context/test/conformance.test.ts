import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { bearer } from '../src/index.js'

const v = vectors<{
  issuer: string
  audience: string
  now: number
  clockSkewSeconds: number
  algorithms: string[]
  jwks: { keys: object[] }
  cases: { reason: string; token: string; sub?: string; fails?: true }[]
}>('tokens')

// The issuer of the vectors exists only here: discovery and the JWKS are answered by a stub fetch, and the clock stands
// at the vectors' instant.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: v.now * 1000 })
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url === `${v.issuer}/.well-known/openid-configuration`) return Response.json({ issuer: v.issuer, jwks_uri: `${v.issuer}/jwks` })
    if (url === `${v.issuer}/jwks`) return Response.json(v.jwks)
    return new Response(null, { status: 404 })
  })
})
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('spec/conformance/tokens.json', () => {
  const authenticate = bearer({ issuer: v.issuer, audience: v.audience, algorithms: v.algorithms, clockTolerance: v.clockSkewSeconds })
  const header = (token: string) => (name: string) => (name === 'authorization' ? `Bearer ${token}` : undefined)

  it.each(v.cases.filter((c) => !c.fails))('accepts $reason', async (c) => {
    expect((await authenticate(header(c.token)))?.id).toBe(c.sub)
  })

  it.each(v.cases.filter((c) => c.fails))('refuses $reason', async (c) => {
    await expect(authenticate(header(c.token))).rejects.toMatchObject({ name: 'InvalidTokenError' })
  })
})
