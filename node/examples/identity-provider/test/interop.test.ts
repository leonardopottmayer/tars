import { type ChildProcess, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { dirname } from 'node:path'
import { bearer } from '@leonardopottmayer/tars-user-context'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import * as samlify from 'samlify'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp, settings } from '../src/app.js'

/**
 * Tars for .NET and Tars for Node as each other's identity provider: tokens of each verified by the other, and SAML
 * responses of each read by an SP library of the other language (spec/saml.md). The .NET example
 * (dotnet/examples/Pottmayer.Tars.Examples.IdentityProvider) runs from its build, named by
 * TARS_DOTNET_IDENTITY_PROVIDER_EXAMPLE (the path to its .dll). Without it, the test is skipped.
 */
const dll = process.env.TARS_DOTNET_IDENTITY_PROVIDER_EXAMPLE
let dotnet: ChildProcess | undefined
let dotnetBase = ''
let nodeBase = ''
let close = () => {}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      s.close(() => resolve(port))
    })
  })

/** A browser: keeps each origin's cookies, doesn't follow redirects. The example's sign-in is the X-Example-User header. */
function browser() {
  const jars = new Map<string, Map<string, string>>()
  return async (url: string, init: RequestInit & { user?: string } = {}) => {
    const { origin } = new URL(url)
    const jar = jars.get(origin) ?? new Map<string, string>()
    jars.set(origin, jar)
    const headers = { ...(init.headers as Record<string, string>), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(init.user ? { 'x-example-user': init.user } : {}) }
    const res = await fetch(url, { ...init, headers, redirect: 'manual' })
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(';')[0]!.split('=')
      if (v) jar.set(k!, v)
      else jar.delete(k!)
    }
    return res
  }
}

/** Follows the browser from `url`, signing `user` in and consenting when asked, to the first answer that isn't a redirect into the provider. */
async function signIn(b: ReturnType<typeof browser>, url: string, user: string, until: (location: string) => boolean) {
  let res = await b(url)
  for (let i = 0; i < 12 && res.status >= 300 && res.status < 400; i++) {
    const location = new URL(res.headers.get('location')!, url).href
    if (until(location)) return location
    if (location.startsWith('https://app.example/')) {
      const base = new URL(url).origin
      const id = new URL(location).searchParams.get('interaction')!
      const described = (await (await b(`${base}/connect/interactions/${id}`, { user })).json()) as { prompt: string }
      const answer = await b(`${base}/connect/interactions/${id}/${described.prompt}`, {
        method: 'POST',
        user,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(described.prompt === 'consent' ? { scopes: ['openid', 'email'] } : {}),
      })
      expect(answer.status, await answer.clone().text()).toBe(200)
      const next = new URL(((await answer.json()) as { redirectTo: string }).redirectTo, base).href
      // The next page may be the application's again (consent after login): go round once more.
      res = next.startsWith('https://app.example/') ? Response.redirect(next, 303) : await b(next)
      url = next.startsWith('https://app.example/') ? url : next
      continue
    }
    url = location
    res = await b(url)
  }
  return res
}

/** The authorization code flow with PKCE against `issuer`, to the tokens. */
async function codeFlow(issuer: string, client: { id: string; redirectUri: string; resource: string }, user: string) {
  const b = browser()
  const verifier = randomBytes(32).toString('base64url')
  const query = new URLSearchParams({
    response_type: 'code', client_id: client.id, redirect_uri: client.redirectUri, scope: 'openid email', state: 's', nonce: 'n',
    resource: client.resource, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })
  const back = await signIn(b, `${issuer}/connect/authorize?${query}`, user, (l) => l.startsWith(client.redirectUri))
  expect(typeof back, 'the flow ends on the redirect URI').toBe('string')
  const code = new URL(back as string).searchParams.get('code')!
  const token = await fetch(`${issuer}/connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: client.redirectUri, client_id: client.id, code_verifier: verifier, resource: client.resource }),
  })
  expect(token.status, await token.clone().text()).toBe(200)
  return (await token.json()) as { access_token: string; id_token: string }
}

/** The SAML form a page posts on load: its action and fields. */
const postedForm = async (res: Response | string) => {
  expect(typeof res === 'string' ? 0 : res.status).toBe(200)
  const html = await (res as Response).text()
  const field = (name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1]?.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)))
  return { action: /action="([^"]+)"/.exec(html)![1]!.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c))), SAMLResponse: field('SAMLResponse')!, RelayState: field('RelayState') }
}

beforeAll(async () => {
  if (!dll) return
  const [nodePort, dotnetPort] = await Promise.all([freePort(), freePort()])
  nodeBase = `http://127.0.0.1:${nodePort}`
  dotnetBase = `http://127.0.0.1:${dotnetPort}`
  const server = createHttpServer(await createApp(nodeBase, dotnetBase)).listen(nodePort, '127.0.0.1')
  close = () => server.close()
  dotnet = spawn('dotnet', [dll], {
    cwd: dirname(dll),
    stdio: 'inherit',
    env: { ...process.env, ASPNETCORE_URLS: dotnetBase, Tars__Security__Identity__Jwt__Issuer: `${dotnetBase}/`, Example__NodeIssuer: nodeBase },
  })
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${dotnetBase}/.well-known/openid-configuration`)).ok) break
    } catch {
      if (i > 120) throw new Error('The .NET example did not start.')
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  // samlify wants a schema validator before it reads a response. The test skips XSD validation; an SP should
  // validate (@authenio/samlify-xsd-schema-validator or similar).
  samlify.setSchemaValidator({ validate: async () => 'skipped' })
}, 90_000)

afterAll(() => {
  close()
  dotnet?.kill()
})

it.skipIf(!dll)('interop: a .NET provider token is verified by Node', async () => {
  const issuer = `${dotnetBase}/`
  const tokens = await codeFlow(dotnetBase, { id: 'node-app', redirectUri: 'https://node-app.example/cb', resource: 'https://node-api.example/api' }, 'ana')
  const user = await bearer({ issuer, audience: 'https://node-api.example/api' })((name) => (name.toLowerCase() === 'authorization' ? `Bearer ${tokens.access_token}` : undefined))
  expect(user).toMatchObject({ id: 'ana', clientId: 'node-app' })
  const { jwks_uri } = (await (await fetch(`${dotnetBase}/.well-known/openid-configuration`)).json()) as { jwks_uri: string }
  const { payload } = await jwtVerify(tokens.id_token, createRemoteJWKSet(new URL(jwks_uri)), { issuer, audience: 'node-app' })
  expect(payload).toMatchObject({ sub: 'ana', nonce: 'n' })
  // With an access token, the scopes' claims are at UserInfo, not in the ID token (spec/identity-provider.md).
  const info = await fetch(`${dotnetBase}/connect/userinfo`, { headers: { authorization: `Bearer ${tokens.access_token}` } })
  expect(info.status, await info.clone().text()).toBe(200)
  expect(await info.json()).toMatchObject({ sub: 'ana', email: 'ana@example.com' })
})

it.skipIf(!dll)('interop: a Node provider token is verified by .NET', async () => {
  const tokens = await codeFlow(nodeBase, settings.client, 'bea')
  const me = await fetch(`${dotnetBase}/api/me`, { headers: { authorization: `Bearer ${tokens.access_token}` } })
  expect(me.status, await me.clone().text()).toBe(200)
  expect(await me.json()).toMatchObject({ sub: 'bea', client_id: settings.client.id })
})

it.skipIf(!dll)('interop: a .NET SAML response is read by samlify', async () => {
  const idp = samlify.IdentityProvider({ metadata: await (await fetch(`${dotnetBase}/saml/metadata`)).text() })
  const sp = samlify.ServiceProvider({
    entityID: 'https://node-sp.example/saml',
    assertionConsumerService: [{ Binding: samlify.Constants.namespace.binding.post, Location: 'https://node-sp.example/saml/acs' }],
    wantAssertionsSigned: true,
  })
  const { context } = sp.createLoginRequest(idp, 'redirect')
  const form = await postedForm(await signIn(browser(), context, 'cai', () => false))
  expect(form.action).toBe('https://node-sp.example/saml/acs')
  const { extract } = await sp.parseLoginResponse(idp, 'post', { body: { SAMLResponse: form.SAMLResponse } })
  expect(extract.nameID).toBe('cai@example.com')
  expect(extract.attributes).toMatchObject({ email: 'cai@example.com', name: 'User cai' })
})

it.skipIf(!dll)('interop: a Node SAML response is read by ITfoxtec (.NET)', async () => {
  const b = browser()
  const form = await postedForm(await signIn(b, `${dotnetBase}/sp/login`, 'dee', () => false))
  expect(form.action).toBe(`${dotnetBase}/sp/acs`)
  const acs = await fetch(form.action, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ SAMLResponse: form.SAMLResponse, RelayState: form.RelayState ?? '' }),
  })
  expect(acs.status, await acs.clone().text()).toBe(200)
  expect(await acs.json()).toMatchObject({ nameId: 'dee@example.com', relayState: '/home', attributes: { email: 'dee@example.com', name: 'User dee' } })
})
