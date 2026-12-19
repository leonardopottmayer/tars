import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pkce } from '@leonardopottmayer/tars-identity-provider'
import { userFromClaims } from '@leonardopottmayer/tars-user-context'
import { calculateJwkThumbprint, createRemoteJWKSet, decodeJwt, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { identityProvider, isPublicHost, memoryAdapter, type TarsAdapter, TOKEN_EXCHANGE } from '../src/index.js'
import { POSTGRES_URL, postgres, sqlite } from './databases.js'

const REDIRECT = 'http://127.0.0.1/cb'
let server: Server
let issuer: string
let idp: Awaited<ReturnType<typeof identityProvider>>
const previousKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'pem' }) as string

const options = (issuer: string): Parameters<typeof identityProvider>[0] => ({
  issuer,
  signingKey: { kid: 'key-1', privateKeyPem: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string },
  publishedKeys: [{ kid: 'key-0', publicKeyPem: previousKey }],
  cookieKeys: ['test-cookie-key-0123456789abcdef'],
  loginUrl: 'https://app.example/login',
  consentUrl: 'https://app.example/consent',
  deviceUrl: 'https://app.example/device',
  // The application's own sign-in: here a bearer token that is just the user id.
  authenticate: async (header) => {
    const sub = header('authorization')?.replace(/^Bearer /, '')
    return sub ? userFromClaims({ sub, client_id: 'app', iat: 1_700_000_000, amr: ['pwd'] }) : undefined
  },
  findAccount: async (sub) => ({ name: `User ${sub}`, email: `${sub}@example.com`, email_verified: true }),
  scopes: [{ name: 'notes:read', description: 'Read your notes' }],
  resources: [{ uri: 'https://api.example/mcp', scopes: ['mcp', 'notes:read'] }],
  clients: [
    { client_id: 'web', token_endpoint_auth_method: 'none', redirect_uris: [REDIRECT] },
    { client_id: 'first', token_endpoint_auth_method: 'none', redirect_uris: [REDIRECT], first_party: true },
    { client_id: 'service', client_secret: 'service-secret-service-secret-12', grant_types: ['client_credentials', TOKEN_EXCHANGE], response_types: [], redirect_uris: [] },
    { client_id: 'tv', token_endpoint_auth_method: 'none', grant_types: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'], response_types: [], redirect_uris: [] },
  ],
})

beforeAll(async () => {
  server = createServer()
  await new Promise<void>((r) => server.listen(0, r))
  issuer = `http://localhost:${(server.address() as AddressInfo).port}`
  idp = await identityProvider(options(issuer))
  server.on('request', idp.handler)
})

afterAll(() => server.close())

/** A browser: follows nothing on its own, keeps the provider's cookies. */
function browser(base = issuer) {
  const jar = new Map<string, string>()
  return async (url: string, init: RequestInit = {}) => {
    const res = await fetch(new URL(url, base), {
      ...init,
      redirect: 'manual',
      headers: { ...(init.headers as Record<string, string>), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const [k, v] = pair!.split('=')
      if (v) jar.set(k!, v)
      else jar.delete(k!)
    }
    return res
  }
}

const post = (b: ReturnType<typeof browser>, url: string, body: unknown, token?: string) =>
  b(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })

const form = (url: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(new URL(url, issuer), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) })

const basic = (id: string, secret: string) => ({ authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` })

/** Runs an authorization request to its redirect; consents with `grant` when asked. */
async function authorize(b: ReturnType<typeof browser>, clientId: string, scope: string, grant?: string[], extra: Record<string, string> = {}) {
  const verifier = randomBytes(32).toString('base64url')
  const query = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope, state: 'st', ...(scope.includes('openid') ? { nonce: 'n1' } : {}),
    code_challenge: pkce.challenge(verifier), code_challenge_method: 'S256', ...extra,
  })
  let res = await b(`/connect/authorize?${query}`)
  const prompts: string[] = []
  for (let i = 0; i < 4 && res.status === 303 && res.headers.get('location')!.startsWith('https://app.example/'); i++) {
    const id = new URL(res.headers.get('location')!).searchParams.get('interaction')!
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    const described = await (await b(`/connect/interactions/${id}`)).json() as any
    prompts.push(described.prompt)
    const answer = described.prompt === 'login'
      ? await post(b, `/connect/interactions/${id}/login`, {}, 'user-1')
      : grant ? await post(b, `/connect/interactions/${id}/consent`, { scopes: grant }) : await post(b, `/connect/interactions/${id}/abort`, {})
    res = await b((await answer.json() as any).redirectTo)
  }
  const back = new URL(res.headers.get('location')!)
  return { back, verifier, prompts }
}

describe('identity provider over oidc-provider', () => {
  it('serves the same metadata at both well-known paths', async () => {
    const openid = await (await fetch(`${issuer}/.well-known/openid-configuration`)).json() as any
    const oauth = await (await fetch(`${issuer}/.well-known/oauth-authorization-server`)).json() as any
    expect(oauth).toEqual(openid)
    expect(openid).toMatchObject({
      token_endpoint: `${issuer}/connect/token`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
      id_token_signing_alg_values_supported: ['ES256'],
      dpop_signing_alg_values_supported: ['ES256'],
      client_id_metadata_document_supported: true,
    })
    // The signing key and the one published beside it, for rotation.
    const jwks = await (await fetch(`${issuer}/.well-known/jwks.json`)).json() as any
    expect(jwks.keys.map((k: any) => k.kid)).toEqual(['key-1', 'key-0'])
    expect(jwks.keys.some((k: any) => 'd' in k)).toBe(false)
  })

  it('runs the authorization code flow through login and consent, then remembers the consent', async () => {
    const b = browser()
    const { back, verifier, prompts } = await authorize(b, 'web', 'openid profile notes:read', ['openid', 'profile', 'notes:read'])
    expect(prompts).toEqual(['login', 'consent'])
    expect(back.searchParams.get('iss')).toBe(issuer)
    expect(back.searchParams.get('state')).toBe('st')

    const tokens = await (await form('/connect/token', {
      grant_type: 'authorization_code', client_id: 'web', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, code_verifier: verifier,
    })).json() as any
    const { payload, protectedHeader } = await jwtVerify(tokens.access_token, createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`)), { issuer, audience: 'tars' })
    expect(protectedHeader).toMatchObject({ alg: 'ES256', typ: 'at+jwt', kid: 'key-1' })
    expect(payload).toMatchObject({ sub: 'user-1', client_id: 'web', scope: 'openid profile notes:read', auth_time: 1_700_000_000, amr: ['pwd'] })
    // An access token goes with the ID token, so the profile claims are at UserInfo, not in the ID token.
    const idToken = decodeJwt(tokens.id_token)
    expect(idToken).toMatchObject({ sub: 'user-1', aud: 'web', nonce: 'n1' })
    expect(idToken.name).toBeUndefined()
    const userinfo = await fetch(`${issuer}/connect/userinfo`, { headers: { authorization: `Bearer ${tokens.access_token}` } })
    expect(await userinfo.json()).toEqual({ sub: 'user-1', name: 'User user-1' })
    expect((await fetch(`${issuer}/connect/userinfo`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401)

    // Another browser: a new login, but no consent screen.
    const again = await authorize(browser(), 'web', 'openid notes:read')
    expect(again.prompts).toEqual(['login'])
    expect(again.back.searchParams.get('code')).toBeTruthy()
  })

  it('skips consent for a first-party client and targets the requested resource', async () => {
    const { back, verifier, prompts } = await authorize(browser(), 'first', 'mcp', undefined, { resource: 'https://api.example/mcp' })
    expect(prompts).toEqual(['login'])
    const tokens = await (await form('/connect/token', {
      grant_type: 'authorization_code', client_id: 'first', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, code_verifier: verifier,
    })).json() as any
    expect(decodeJwt(tokens.access_token)).toMatchObject({ aud: 'https://api.example/mcp', scope: 'mcp' })
  })

  it('answers access_denied when the user refuses', async () => {
    const { back } = await authorize(browser(), 'web', 'openid email')
    expect(back.searchParams.get('error')).toBe('access_denied')
  })

  it('refuses a request without PKCE and keeps interactions to their browser', async () => {
    const res = await browser()(`/connect/authorize?response_type=code&client_id=web&redirect_uri=${encodeURIComponent(REDIRECT)}&scope=openid&nonce=n`)
    expect(new URL(res.headers.get('location')!).searchParams.get('error')).toBe('invalid_request')

    const b = browser()
    const query = new URLSearchParams({ response_type: 'code', client_id: 'web', redirect_uri: REDIRECT, scope: 'openid', nonce: 'n', code_challenge: pkce.challenge('a'.repeat(43)), code_challenge_method: 'S256' })
    const id = new URL((await b(`/connect/authorize?${query}`)).headers.get('location')!).searchParams.get('interaction')!
    expect((await browser()(`/connect/interactions/${id}`)).status).toBe(404)
    expect((await post(b, `/connect/interactions/${id}/login`, {})).status).toBe(401)
  })

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const { back, verifier } = await authorize(browser(), 'web', 'openid offline_access', ['openid', 'offline_access'], { prompt: 'consent' })
    const first = await (await form('/connect/token', {
      grant_type: 'authorization_code', client_id: 'web', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, code_verifier: verifier,
    })).json() as any
    expect(first.refresh_token).toBeTruthy()
    const day = 24 * 3600
    const stored = (await idp.provider.RefreshToken.find(first.refresh_token))!
    expect(stored.exp! - stored.iat!).toBe(14 * day)
    // The family started 20 days ago: the rotated token lives only to day 30.
    const adapter = idp.provider.RefreshToken.adapter
    const payload = (await adapter.find(stored.jti))!
    await adapter.upsert(stored.jti, { ...payload, iiat: (payload.iiat as number) - 20 * day }, 14 * day)
    const second = await (await form('/connect/token', { grant_type: 'refresh_token', client_id: 'web', refresh_token: first.refresh_token })).json() as any
    expect(second.refresh_token).not.toBe(first.refresh_token)
    const rotated = (await idp.provider.RefreshToken.find(second.refresh_token))!
    expect(rotated.exp! - rotated.iat!).toBeGreaterThan(10 * day - 5)
    expect(rotated.exp! - rotated.iat!).toBeLessThanOrEqual(10 * day)
    expect((await form('/connect/token', { grant_type: 'refresh_token', client_id: 'web', refresh_token: first.refresh_token })).status).toBe(400)
    const third = await form('/connect/token', { grant_type: 'refresh_token', client_id: 'web', refresh_token: second.refresh_token })
    expect((await third.json() as any).error).toBe('invalid_grant')
  })

  it('revokes a consent: its tokens stop working at once and the consent screen comes back', async () => {
    const { back, verifier } = await authorize(browser(), 'web', 'openid offline_access', ['openid', 'offline_access'], { prompt: 'consent' })
    const tokens = await (await form('/connect/token', {
      grant_type: 'authorization_code', client_id: 'web', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, code_verifier: verifier,
    })).json() as any
    const userinfo = () => fetch(`${issuer}/connect/userinfo`, { headers: { authorization: `Bearer ${tokens.access_token}` } })
    expect((await userinfo()).status).toBe(200)
    await idp.revokeConsent('user-1', 'web')
    expect((await userinfo()).status, 'UserInfo, though the access token has not expired').toBe(401)
    expect((await (await form('/connect/token', { grant_type: 'refresh_token', client_id: 'web', refresh_token: tokens.refresh_token })).json() as any).error).toBe('invalid_grant')
    expect((await authorize(browser(), 'web', 'openid', ['openid'])).prompts).toEqual(['login', 'consent'])
  })

  it('issues client credentials and exchanges a token for another resource, keeping the actor', async () => {
    const cc = await (await form('/connect/token', { grant_type: 'client_credentials', scope: 'notes:read' }, basic('service', 'service-secret-service-secret-12'))).json() as any
    expect(decodeJwt(cc.access_token)).toMatchObject({ sub: 'service', client_id: 'service', aud: 'tars' })

    const exchanged = await (await form('/connect/token', {
      grant_type: TOKEN_EXCHANGE, subject_token: cc.access_token, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      resource: 'https://api.example/mcp',
    }, basic('service', 'service-secret-service-secret-12'))).json() as any
    expect(exchanged.issued_token_type).toBe('urn:ietf:params:oauth:token-type:access_token')
    expect(exchanged.refresh_token).toBeUndefined()
    expect(decodeJwt(exchanged.access_token)).toMatchObject({ sub: 'service', aud: 'https://api.example/mcp', scope: 'notes:read', act: { client_id: 'service' } })
  })

  it('registers clients as RFC 7591 says, refusing grants it does not allow', async () => {
    const json = (body: unknown) => fetch(`${issuer}/connect/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const registered = await (await json({ redirect_uris: ['https://client.example/cb'], client_name: 'Agent' })).json() as any
    expect(registered.client_id).toMatch(/^[0-9a-f]{32}$/)
    expect(registered.client_secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // Stored as its hash, and still accepted.
    expect((await (idp.provider.Client as any).adapter.find(registered.client_id)).client_secret).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect((await form('/connect/revoke', { token: 'unknown' }, basic(registered.client_id, registered.client_secret))).status).toBe(200)
    expect((await form('/connect/revoke', { token: 'unknown' }, basic(registered.client_id, 'wrong'))).status).toBe(401)
    const refused = await json({ redirect_uris: ['https://client.example/cb'], grant_types: ['client_credentials'] })
    expect((await refused.json() as any).error).toBe('invalid_client_metadata')
    expect((await (await json({ redirect_uris: ['https://client.example/cb'], first_party: true })).json() as any).error).toBe('invalid_client_metadata')

    // A native app (a private-use scheme, a loopback port) registers without naming its application_type, and keeps
    // working once read back from the store.
    const native = await (await json({ redirect_uris: ['com.example.app:/cb', 'http://127.0.0.1/cb'], token_endpoint_auth_method: 'none' })).json() as any
    expect(native).toMatchObject({ client_id: expect.stringMatching(/^[0-9a-f]{32}$/) })
    const stored = await (idp.provider.Client as any).adapter.find(native.client_id)
    expect(await idp.provider.Client.validate(stored).then(() => 'valid', (e: Error) => e.message)).toBe('valid')
  })

  it('runs the device flow through the application device page', async () => {
    const device = await (await form('/connect/device', { client_id: 'tv', scope: 'openid' })).json() as any
    expect(device.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/)
    expect(device.verification_uri).toBe(`${issuer}/connect/verify`)
    const b = browser()
    expect((await b('/connect/verify')).headers.get('location')).toBe('https://app.example/device')

    const poll = () => form('/connect/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: 'tv', device_code: device.device_code })
    expect((await (await poll()).json() as any).error).toBe('authorization_pending')

    // The page submits panva's forms at once: replay them as the browser would.
    let res = await b(`/connect/verify?user_code=${device.user_code}`)
    for (let i = 0; i < 6 && res.status === 200; i++) {
      const html = await res.text()
      const action = /action="([^"]+)"/.exec(html)![1]!
      const fields = Object.fromEntries([...html.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]))
      res = await b(action, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) })
    }
    for (let i = 0; i < 4 && res.headers.get('location')!.startsWith('https://app.example/') && !res.headers.get('location')!.includes('result='); i++) {
      const id = new URL(res.headers.get('location')!).searchParams.get('interaction')!
      const described = await (await b(`/connect/interactions/${id}`)).json() as any
      const answer = described.prompt === 'login'
        ? await post(b, `/connect/interactions/${id}/login`, {}, 'user-2')
        : await post(b, `/connect/interactions/${id}/consent`, { scopes: ['openid'] })
      res = await b((await answer.json() as any).redirectTo)
    }
    expect(res.headers.get('location')).toBe('https://app.example/device?result=approved')
    expect(decodeJwt((await (await poll()).json() as any).access_token)).toMatchObject({ sub: 'user-2', client_id: 'tv' })
  })

  it('binds a token to the DPoP key of its request', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256')
    const jwk = await exportJWK(publicKey)
    const proof = await new SignJWT({ htm: 'POST', htu: `${issuer}/connect/token`, jti: randomBytes(8).toString('hex') })
      .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk })
      .setIssuedAt()
      .sign(privateKey)
    const res = await (await form('/connect/token', { grant_type: 'client_credentials' }, { ...basic('service', 'service-secret-service-secret-12'), dpop: proof })).json() as any
    expect(res.token_type).toBe('DPoP')
    expect(decodeJwt(res.access_token).cnf).toEqual({ jkt: await calculateJwkThumbprint(jwk) })
  })

  it('fetches Client ID Metadata Documents only from public hosts', async () => {
    for (const host of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '169.254.169.254', '[::1]', '[fd00::1]', '[::ffff:127.0.0.1]', 'localhost']) expect(await isPublicHost(host)).toBe(false)
    expect(await isPublicHost('8.8.8.8')).toBe(true)

    // The fetch goes out with panva's dispatcher, which checks the address of the connection once it is open.
    const real = globalThis.fetch
    const fetched: RequestInit[] = []
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (!String(url).startsWith('https://8.8.8.8/')) return real(url, init)
      fetched.push(init!)
      return Response.json({ client_id: String(url), redirect_uris: ['https://8.8.8.8/cb'], token_endpoint_auth_method: 'none' })
    })
    try {
      const query = new URLSearchParams({ client_id: 'https://8.8.8.8/client', response_type: 'code', redirect_uri: 'https://8.8.8.8/cb', scope: 'openid', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })
      await browser()(`/connect/authorize?${query}`)
    } finally {
      spy.mockRestore()
    }
    expect(fetched).toHaveLength(1)
    expect((fetched[0] as { dispatcher?: unknown }).dispatcher).toBeDefined()
  })
})

// panva checks a code's `consumed` on what it read before redeeming it: the adapter is what refuses a second redemption.
describe.each([
  ['memory', memoryAdapter, false],
  ['sqlite', sqlite, false],
  ['postgres', postgres, !POSTGRES_URL],
] as const)('redeeming a code on the %s adapter', (_, make, skip) => {
  it.skipIf(skip)('issues tokens to one of ten concurrent requests', async () => {
    const own = createServer()
    await new Promise<void>((r) => own.listen(0, r))
    try {
      const base = `http://localhost:${(own.address() as AddressInfo).port}`
      const Adapter: new (name: string) => TarsAdapter = await make(Date.now)
      // In one process the requests would take turns: a slow read, of a copy as a database answers, has them all read
      // the code before one redeems it.
      const adapter = class extends Adapter {
        constructor(name: string) {
          super(name)
          const find = this.find.bind(this)
          if (name !== 'AuthorizationCode') return
          Object.assign(this, {
            find: async (id: string) => {
              const found = structuredClone(await find(id))
              await new Promise((r) => setTimeout(r, 100))
              return found
            },
          })
        }
      }
      own.on('request', (await identityProvider({ ...options(base), adapter })).handler)
      const { back, verifier } = await authorize(browser(base), 'first', 'openid')
      const body = { grant_type: 'authorization_code', client_id: 'first', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, code_verifier: verifier }
      const responses = await Promise.all(
        Array.from({ length: 10 }, () => fetch(`${base}/connect/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })),
      )
      expect(responses.map((r) => r.status).sort()).toEqual([200, ...Array(9).fill(400)])
    } finally {
      own.close()
    }
  })
})
