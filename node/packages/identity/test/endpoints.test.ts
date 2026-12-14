import { generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { bearer, currentUser, runWithUser, userFromClaims } from '@leonardopottmayer/tars-user-context'
import { tarsUser as fastifyUser } from '@leonardopottmayer/tars-user-context/fastify'
import { tarsUser } from '@leonardopottmayer/tars-user-context/node'
import express from 'express'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { tarsIdentity } from '../src/fastify.js'
import {
  identityEndpoints,
  type IdentityEndpointsOptions,
  magicLinks,
  memoryMagicLinkStore,
  memoryRefreshTokenStore,
  memoryRevocationStore,
  refreshTokens,
  revocationCheck,
  tokenIssuer,
} from '../src/index.js'
import { identityMiddleware } from '../src/node.js'

const privateKeyPem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

async function setup(overrides: Partial<IdentityEndpointsOptions> = {}, issuerUrl = 'http://auth.test') {
  const sent: { target: string; url: string }[] = []
  const links = magicLinks({ store: memoryMagicLinkStore() })
  const revocations = memoryRevocationStore()
  const identity = identityEndpoints({
    issuer: await tokenIssuer({ issuer: issuerUrl, audience: 'app', keys: [{ kid: 'k1', privateKeyPem }] }),
    refresh: refreshTokens({ store: memoryRefreshTokenStore() }),
    password: async ({ username, password }) => (username === 'ana' && password === 'pw' ? { subject: 'u-ana', claims: { tenant_key: 'acme' } } : undefined),
    apiKey: async (key) => (key === 'key-1' ? { subject: 'u-bot' } : undefined),
    magicLink: {
      links,
      baseUrl: 'https://app.test/sign-in',
      send: async (target, url) => void sent.push({ target, url }),
      resolve: async (payload) => (payload.target === 'ana@example.com' ? { subject: 'u-ana' } : undefined),
    },
    revocation: { store: revocations },
    allowedReturnUrlOrigins: ['https://app.test'],
    ...overrides,
  })
  return { identity, sent, revocations }
}

const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://auth.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })

describe('identityEndpoints', () => {
  it('signs in with a password, tokens in headers, and refuses wrong or missing input', async () => {
    const { identity } = await setup()
    const ok = (await identity.handle(post('/identity/sign-in/password', { username: 'ana', password: 'pw' })))!
    expect(ok.status).toBe(200)
    expect(ok.headers.get('authorization')).toMatch(/^Bearer ey/)
    expect(ok.headers.get('x-refresh-token')).toMatch(/:/)
    expect(ok.headers.get('cache-control')).toBe('no-store')
    expect(await ok.json()).toMatchObject({ message: 'Signed in.', expiresAt: expect.any(Number) })

    const wrong = (await identity.handle(post('/identity/sign-in/password', { username: 'ana', password: 'no' })))!
    expect(wrong.status).toBe(401)
    expect(await wrong.json()).toMatchObject({ code: 'Tars.Unauthorized', instance: '/identity/sign-in/password' })
    const missing = (await identity.handle(post('/identity/sign-in/password', {})))!
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ code: 'Tars.Validation' })
    expect((await identity.handle(post('/identity/sign-in/password', { username: 'a'.repeat(257), password: 'x' })))!.status).toBe(400)
    expect(await identity.handle(post('/elsewhere'))).toBeUndefined()
  })

  it('refreshes with rotation, and refuses the spent token', async () => {
    const { identity } = await setup()
    const signIn = (await identity.handle(post('/identity/sign-in/api-key', undefined, { 'x-api-key': 'key-1' })))!
    const rt = signIn.headers.get('x-refresh-token')!
    const refreshed = (await identity.handle(post('/identity/refresh', undefined, { 'x-refresh-token': rt })))!
    expect(refreshed.status).toBe(200)
    expect(refreshed.headers.get('x-refresh-token')).not.toBe(rt)
    expect((await identity.handle(post('/identity/refresh', undefined, { 'x-refresh-token': rt })))!.status).toBe(401)
    expect((await identity.handle(post('/identity/sign-in/api-key', undefined, { 'x-api-key': 'nope' })))!.status).toBe(401)
  })

  it('sends a magic link, checks the return URL, and signs in once with it', async () => {
    const { identity, sent } = await setup()
    expect((await identity.handle(post('/identity/sign-in/magic-link/request', { target: 'ana@example.com', returnUrl: 'https://evil.test/x' })))!.status).toBe(400)
    expect((await identity.handle(post('/identity/sign-in/magic-link/request', { target: 'ana@example.com', returnUrl: '//evil.test' })))!.status).toBe(400)
    const requested = (await identity.handle(post('/identity/sign-in/magic-link/request', { target: 'ana@example.com', returnUrl: '/cards' })))!
    expect(await requested.json()).toMatchObject({ message: 'Magic link sent.' })
    const token = new URL(sent[0]!.url).searchParams.get('token')!
    expect(sent[0]!.url).toMatch(/^https:\/\/app\.test\/sign-in\?token=/)
    expect((await identity.handle(post('/identity/sign-in/magic-link/consume', { token })))!.status).toBe(200)
    expect((await identity.handle(post('/identity/sign-in/magic-link/consume', { token })))!.status).toBe(401)
  })

  it('delivers in cookies, reads the refresh cookie, and clears them on sign-out', async () => {
    const { identity } = await setup({ delivery: { mode: 'cookie', refreshCookiePath: '/identity/refresh' } })
    const signIn = (await identity.handle(post('/identity/sign-in/password', { username: 'ana', password: 'pw' })))!
    const cookies = signIn.headers.getSetCookie()
    expect(cookies[0]).toMatch(/^tars\.at=ey.*; Path=\/; Expires=.*; HttpOnly; Secure; SameSite=Lax$/)
    expect(cookies[1]).toMatch(/^tars\.rt=.*; Path=\/identity\/refresh;/)
    expect(signIn.headers.get('authorization')).toBeNull()
    const rt = cookies[1]!.split(';')[0]!
    expect((await identity.handle(post('/identity/refresh', undefined, { cookie: rt })))!.status).toBe(200)

    const user = userFromClaims({ sub: 'u-ana', client_id: 'tars', jti: 'j1', exp: Math.floor(Date.now() / 1000) + 60 })
    const out = (await runWithUser(user, () => identity.handle(post('/identity/sign-out'))))!
    expect(out.headers.getSetCookie()).toEqual([expect.stringMatching(/^tars\.at=; Path=\/; Max-Age=0/), expect.stringMatching(/^tars\.rt=; Path=\/identity\/refresh; Max-Age=0/)])
  })

  it('answers in the body, and picks the mode from the client in hybrid', async () => {
    const body = (await (await setup({ delivery: { mode: 'body' } })).identity.handle(post('/identity/sign-in/api-key', undefined, { 'x-api-key': 'key-1' })))!
    expect(await body.json()).toMatchObject({ access_token: expect.any(String), refresh_token: expect.any(String), expires_at: expect.any(Number), token_type: 'Bearer' })
    const { identity } = await setup({ delivery: { mode: 'hybrid' } })
    const web = (await identity.handle(post('/identity/sign-in/api-key', undefined, { 'x-api-key': 'key-1', 'x-client-type': 'web' })))!
    expect(web.headers.getSetCookie()).toHaveLength(2)
    const api = (await identity.handle(post('/identity/sign-in/api-key', undefined, { 'x-api-key': 'key-1' })))!
    expect(api.headers.get('authorization')).toMatch(/^Bearer /)
  })

  it('needs a user to sign out', async () => {
    const { identity } = await setup()
    const response = (await identity.handle(post('/identity/sign-out')))!
    expect(response.status).toBe(401)
  })
})

// One app that issues and verifies: discovery and the JWKS come from its own routes, sign-out revokes the token.
async function roundTrip(base: string) {
  const signIn = await fetch(`${base}/identity/sign-in/password`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ana', password: 'pw' }) })
  expect(signIn.status).toBe(200)
  const authorization = signIn.headers.get('authorization')!
  const me = await fetch(`${base}/me`, { headers: { authorization } })
  expect(await me.json()).toEqual({ id: 'u-ana', tenant: 'acme' })
  expect((await fetch(`${base}/identity/sign-out`, { method: 'POST', headers: { authorization } })).status).toBe(200)
  expect((await fetch(`${base}/me`, { headers: { authorization } })).status).toBe(401)
}

describe('adapters', () => {
  it('Express middleware, with express.json() before it', async () => {
    const server = createServer().listen(0)
    await new Promise((r) => server.once('listening', r))
    const base = `http://localhost:${(server.address() as AddressInfo).port}`
    const { identity, revocations } = await setup({}, base)
    const app = express()
    app.use(express.json())
    app.use(tarsUser(revocationCheck(bearer({ issuer: base, audience: 'app' }), revocations)))
    app.use(identityMiddleware(identity))
    app.get('/me', (_req, res) => void res.json({ id: currentUser()?.id, tenant: currentUser()?.tenantKey }))
    server.on('request', app)
    try {
      await roundTrip(base)
    } finally {
      server.close()
    }
  })

  it('Fastify plugin', async () => {
    // The issuer URL is the app's own, so take a free port first.
    const probe = createServer().listen(0)
    await new Promise((r) => probe.once('listening', r))
    const base = `http://localhost:${(probe.address() as AddressInfo).port}`
    await new Promise((r) => probe.close(r))
    const real = Fastify()
    const { identity, revocations } = await setup({}, base)
    await real.register(fastifyUser, { authenticate: revocationCheck(bearer({ issuer: base, audience: 'app' }), revocations) })
    await real.register(tarsIdentity, { identity })
    real.get('/me', async () => ({ id: currentUser()?.id, tenant: currentUser()?.tenantKey }))
    await real.listen({ port: Number(new URL(base).port) })
    try {
      await roundTrip(base)
    } finally {
      await real.close()
    }
  })
})
