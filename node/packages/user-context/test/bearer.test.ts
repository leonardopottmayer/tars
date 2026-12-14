import { SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AUDIENCE, startIssuer } from '../../../test-support/issuer.js'
import { bearer, InvalidTokenError, userFromClaims } from '../src/index.js'

let issuer: Awaited<ReturnType<typeof startIssuer>>
let authenticate: ReturnType<typeof bearer>
const withToken = (token: string | undefined) => authenticate((name) => (name === 'authorization' && token ? `Bearer ${token}` : undefined))
const refused = (token: string) => expect(withToken(token)).rejects.toBeInstanceOf(InvalidTokenError)

beforeAll(async () => {
  issuer = await startIssuer()
  authenticate = bearer({ issuer: issuer.issuer, audience: AUDIENCE })
})
afterAll(() => issuer.close())

describe('bearer', () => {
  it('reads the user from a valid token, keys found through discovery', async () => {
    const user = await withToken(await issuer.sign({ sub: 'u-42', tenant_key: 'acme', scope: 'orders:read orders:write', plan: 'pro' }))
    expect(user).toMatchObject({ id: 'u-42', clientId: 'orders-web', tenantKey: 'acme', scopes: ['orders:read', 'orders:write'] })
    expect(user?.claims.plan).toBe('pro')
  })

  it('treats a request without a token as anonymous', async () => {
    expect(await withToken(undefined)).toBeUndefined()
  })

  it('reads the token from a cookie when told to, the header still first', async () => {
    const fromCookie = bearer({ issuer: issuer.issuer, audience: AUDIENCE, cookie: 'tars.at' })
    const cookie = `theme=dark; tars.at=${await issuer.sign({ sub: 'u-cookie' })}`
    expect(await fromCookie((name) => (name === 'cookie' ? cookie : undefined))).toMatchObject({ id: 'u-cookie' })
    const header = `Bearer ${await issuer.sign({ sub: 'u-header' })}`
    expect(await fromCookie((name) => (name === 'cookie' ? cookie : name === 'authorization' ? header : undefined))).toMatchObject({ id: 'u-header' })
    expect(await authenticate((name) => (name === 'cookie' ? cookie : undefined))).toBeUndefined()
  })

  it('refuses another scheme', async () => {
    await expect(authenticate(() => 'Basic dXNlcjpwYXNz')).rejects.toBeInstanceOf(InvalidTokenError)
  })

  it('refuses what spec/tokens.md refuses', async () => {
    const now = Math.floor(Date.now() / 1000)
    await refused(await issuer.sign({}, { typ: 'JWT' })) // an ID token or any other JWT
    await refused(await issuer.sign({ aud: 'billing-api' }))
    await refused(await issuer.sign({ iss: 'https://evil.example' }))
    await refused(await issuer.sign({ exp: now - 61 })) // beyond the 60 s skew
    await refused(await issuer.sign({ client_id: undefined }))
    await refused(`${(await issuer.sign()).slice(0, -4)}AAAA`) // signature tampered
    // alg none
    const [, payload] = (await issuer.sign()).split('.')
    await refused(`${Buffer.from('{"alg":"none","typ":"at+jwt"}').toString('base64url')}.${payload}.`)
  })

  it('accepts a token expired less than 60 s ago', async () => {
    expect(await withToken(await issuer.sign({ exp: Math.floor(Date.now() / 1000) - 30 }))).toBeDefined()
  })

  it('picks up a rotated key without a restart, refetching the JWKS once', async () => {
    await withToken(await issuer.sign())
    const before = issuer.jwksFetches
    await issuer.rotate()
    // The refetch is rate-limited (30 s in jose): a new kid right after a fetch waits for it.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
    expect(await withToken(await issuer.sign({ sub: 'after-rotation' }))).toMatchObject({ id: 'after-rotation' })
    expect(issuer.jwksFetches).toBe(before + 1)
    vi.useRealTimers()
  })

  it('answers a 500, not a 401, when the issuer cannot be reached', async () => {
    const offline = bearer({ issuer: 'http://localhost:1', audience: AUDIENCE })
    const error = await offline(() => 'Bearer a.b.c').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(InvalidTokenError)
  })
})

it('HS256 with a shared secret, no discovery', async () => {
  const secret = 'a-secret-of-at-least-32-bytes-long!!'
  const hs = bearer({ issuer: 'https://auth.example', audience: AUDIENCE, secret })
  const token = await new SignJWT({ sub: 'u-1', client_id: 'cli', jti: 'f'.repeat(32) })
    .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
    .setIssuer('https://auth.example')
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(secret))
  expect(await hs(() => `Bearer ${token}`)).toMatchObject({ id: 'u-1' })
  // An ES256 verifier refuses HS256: the algorithm list is the guard.
  await refused(token)
})

it('userFromClaims builds the same user from claims verified elsewhere', () => {
  expect(userFromClaims({ sub: 'u', client_id: 'c' })).toEqual({ id: 'u', clientId: 'c', scopes: [], claims: { sub: 'u', client_id: 'c' } })
})
