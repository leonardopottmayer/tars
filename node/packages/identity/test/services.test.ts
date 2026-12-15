import { generateKeyPairSync } from 'node:crypto'
import { bearer, InvalidTokenError } from '@leonardopottmayer/tars-user-context'
import { decodeProtectedHeader, jwtVerify, createLocalJWKSet } from 'jose'
import { describe, expect, it } from 'vitest'
import {
  hashSecret,
  magicLinks,
  memoryMagicLinkStore,
  memoryRefreshTokenStore,
  memoryRevocationStore,
  refreshTokens,
  revocationCheck,
  tokenIssuer,
} from '../src/index.js'

const pem = (format: 'pkcs8' | 'sec1' = 'pkcs8') =>
  generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: format, format: 'pem' }).toString()
const publicPem = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'pem' }).toString()

describe('tokenIssuer', () => {
  it('issues RFC 9068 tokens that the published JWKS verifies', async () => {
    const issuer = await tokenIssuer({ issuer: 'https://auth.test', audience: 'orders-api', clientId: 'orders-web', keys: [{ kid: 'k2', privateKeyPem: pem('sec1') }, { kid: 'k1', publicKeyPem: publicPem() }] })
    const { accessToken, jti, expiresAt } = await issuer.issue({ subject: 'u-1', claims: { tenant_key: 'acme', sub: 'evil' }, sessionVersion: 3 })
    expect(decodeProtectedHeader(accessToken)).toEqual({ alg: 'ES256', typ: 'at+jwt', kid: 'k2' })
    expect(issuer.jwks().keys.map((k) => k.kid)).toEqual(['k2', 'k1'])
    expect(issuer.jwks().keys[0]).not.toHaveProperty('d')
    const { payload } = await jwtVerify(accessToken, createLocalJWKSet(issuer.jwks()), { issuer: 'https://auth.test', audience: 'orders-api', typ: 'at+jwt' })
    expect(payload).toMatchObject({ sub: 'u-1', client_id: 'orders-web', jti, exp: expiresAt, sv: 3, tenant_key: 'acme' })
    expect(jti).toMatch(/^[0-9a-f]{32}$/)
    expect(payload.exp! - payload.iat!).toBe(900)
    expect(issuer.discovery()).toEqual({ issuer: 'https://auth.test', jwks_uri: 'https://auth.test/.well-known/jwks.json' })
  })

  it('refuses bad keys at once', async () => {
    await expect(tokenIssuer({ issuer: 'x', audience: 'y' })).rejects.toThrow(/privateKeyPem/)
    await expect(tokenIssuer({ issuer: 'x', audience: 'y', keys: [{ kid: 'a', privateKeyPem: pem() }, { kid: 'b', privateKeyPem: pem() }] })).rejects.toThrow(/Only one/)
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    await expect(tokenIssuer({ issuer: 'x', audience: 'y', keys: [{ kid: 'a', privateKeyPem: rsa }] })).rejects.toThrow(/P-256/)
    await expect(tokenIssuer({ issuer: 'x', audience: 'y', secret: 'short' })).rejects.toThrow(/32 bytes/)
  })

  it('signs HS256 with a secret, which bearer verifies without discovery', async () => {
    const secret = 'a-secret-of-at-least-thirty-two-bytes!'
    const issuer = await tokenIssuer({ issuer: 'svc', audience: 'svc', secret })
    const { accessToken } = await issuer.issue({ subject: 'u-9' })
    const user = await bearer({ issuer: 'svc', audience: 'svc', secret })((name) => (name === 'authorization' ? `Bearer ${accessToken}` : undefined))
    expect(user?.id).toBe('u-9')
    expect(() => issuer.discovery()).toThrow(/ES256/)
  })
})

describe('refreshTokens', () => {
  it('rotates, and a reused token ends every session of its owner', async () => {
    const store = memoryRefreshTokenStore()
    const refresh = refreshTokens({ store })
    const first = await refresh.issue('u-1', { tenant_key: 'acme' })
    const other = await refresh.issue('u-1')
    expect(first.token).toMatch(/^[\w-]{22}:[\w-]{43}$/)
    expect(await refresh.consume(first.token)).toMatchObject({ payload: { subject: 'u-1', claims: { tenant_key: 'acme' } }, rotate: true })
    expect(await refresh.consume(first.token)).toBeUndefined()
    expect(await refresh.consume(other.token)).toBeUndefined()
    expect(await refresh.consume('garbage')).toBeUndefined()
  })

  it('keeps the token without rotation, and revokes it', async () => {
    const refresh = refreshTokens({ store: memoryRefreshTokenStore(), rotation: false })
    const { token } = await refresh.issue('u-1')
    expect((await refresh.consume(token))?.rotate).toBe(false)
    expect(await refresh.consume(token)).toBeDefined()
    await refresh.revoke(token)
    expect(await refresh.consume(token)).toBeUndefined()
  })

  it('expires', async () => {
    let now = Date.now()
    const refresh = refreshTokens({ store: memoryRefreshTokenStore(() => now), lifetime: 60 })
    const { token } = await refresh.issue('u-1')
    now += 61_000
    expect(await refresh.consume(token)).toBeUndefined()
  })
})

it('hashes secrets as .NET does: uppercase hex SHA-256', () => {
  expect(hashSecret('abc')).toBe('BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD')
})

describe('revocationCheck', () => {
  it('refuses a revoked jti and an older session version', async () => {
    const issuer = await tokenIssuer({ issuer: 'svc', audience: 'svc', secret: 'a-secret-of-at-least-thirty-two-bytes!' })
    const store = memoryRevocationStore()
    const authenticate = revocationCheck(bearer({ issuer: 'svc', audience: 'svc', secret: 'a-secret-of-at-least-thirty-two-bytes!' }), store)
    const as = (token: string) => authenticate((name) => (name === 'authorization' ? `Bearer ${token}` : undefined))
    const one = await issuer.issue({ subject: 'u-1', sessionVersion: 0 })
    expect((await as(one.accessToken))?.id).toBe('u-1')
    await store.revokeJti(one.jti, new Date(one.expiresAt * 1000))
    await expect(as(one.accessToken)).rejects.toBeInstanceOf(InvalidTokenError)
    const two = await issuer.issue({ subject: 'u-1', sessionVersion: 0 })
    await store.incrementSessionVersion('u-1')
    await expect(as(two.accessToken)).rejects.toThrow(/session/)
    expect((await as((await issuer.issue({ subject: 'u-1', sessionVersion: 1 })).accessToken))?.id).toBe('u-1')
  })
})

it('magic links are single use', async () => {
  const links = magicLinks({ store: memoryMagicLinkStore() })
  const { token } = await links.issue({ target: 'ana@example.com' })
  expect(await links.consume(token)).toEqual({ target: 'ana@example.com' })
  expect(await links.consume(token)).toBeUndefined()
})
