import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { deflateRawSync } from 'node:zlib'
import { identityProvider } from '@leonardopottmayer/tars-identity-provider-oidc-provider'
import { userFromClaims } from '@leonardopottmayer/tars-user-context'
import * as samlify from 'samlify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SAML_NAME_ID_FORMATS, samlClients, samlIdentityProvider, type SamlServiceProvider } from '../src/index.js'

// The test key and certificate of the conformance vectors' generator, here as the identity provider's.
const generator = readFileSync(new URL('../../../../spec/conformance/generators/saml.mjs', import.meta.url), 'utf8')
const pem = (label: string) => new RegExp(`-----BEGIN ${label}-----[\\s\\S]+?-----END ${label}-----`).exec(generator)![0]

const SP: SamlServiceProvider = {
  entityId: 'https://sp.example/saml',
  displayName: 'Payroll',
  assertionConsumerServices: [{ url: 'https://sp.example/saml/acs', index: 0 }],
  nameIdFormat: SAML_NAME_ID_FORMATS.emailAddress,
  attributes: { email: 'email', name: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name' },
}
const SP2: SamlServiceProvider = { entityId: 'https://sp2.example', assertionConsumerServices: [{ url: 'https://sp2.example/acs', index: 1 }], allowIdpInitiated: true, signResponse: true }

const SP3: SamlServiceProvider = {
  entityId: 'https://sp3.example', assertionConsumerServices: [{ url: 'https://sp.example/saml/acs', index: 0 }], nameIdFormat: SAML_NAME_ID_FORMATS.emailAddress,
  requireSignedRequests: true, signingCertificatePem: pem('CERTIFICATE'),
}
let issuer: string
const server = createServer()

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, r))
  issuer = `http://localhost:${(server.address() as AddressInfo).port}`
  const findAccount = async (sub: string) => ({ email: `${sub}@example.com`, name: `User ${sub}` })
  const { provider, handler } = await identityProvider({
    issuer,
    signingKey: { kid: 'k1', privateKeyPem: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string },
    cookieKeys: ['test-cookie-key-0123456789abcdef'],
    loginUrl: 'https://app.example/login',
    consentUrl: 'https://app.example/consent',
    deviceUrl: 'https://app.example/device',
    authenticate: async (header) => {
      const sub = header('authorization')?.replace(/^Bearer /, '')
      return sub ? userFromClaims({ sub, client_id: 'app', iat: 1_700_000_000, amr: ['pwd'] }) : undefined
    },
    findAccount,
    clients: samlClients(issuer, [SP, SP2, SP3]),
  })
  const saml = samlIdentityProvider({
    provider, issuer, findAccount, signingCertificatePem: pem('CERTIFICATE'), signingKeyPem: pem('PRIVATE KEY'), serviceProviders: [SP, SP2, SP3],
  })
  server.on('request', (req, res) => void saml(req, res, () => handler(req, res)))
})
afterAll(() => server.close())

function browser() {
  const jar = new Map<string, string>()
  return async (url: string, init: RequestInit = {}) => {
    const res = await fetch(new URL(url, issuer), { ...init, redirect: 'manual', headers: { ...(init.headers as Record<string, string>), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } })
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(';')[0]!.split('=')
      if (v) jar.set(k!, v)
      else jar.delete(k!)
    }
    return res
  }
}

const authnRequest = (over: { id?: string; nameIdFormat?: string; extra?: string } = {}) =>
  `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${over.id ?? `_${randomBytes(16).toString('hex')}`}" Version="2.0" IssueInstant="${new Date().toISOString()}" Destination="${issuer}/saml/sso" AssertionConsumerServiceURL="https://sp.example/saml/acs"${over.extra ?? ''}><saml:Issuer>${SP.entityId}</saml:Issuer><samlp:NameIDPolicy Format="${over.nameIdFormat ?? SAML_NAME_ID_FORMATS.emailAddress}"/></samlp:AuthnRequest>`

const redirect = (xml: string) => `/saml/sso?SAMLRequest=${encodeURIComponent(deflateRawSync(xml).toString('base64'))}&RelayState=rs-1`

/** Follows redirects, signing in as user-1 (or aborting) at the interaction, to the page that posts to the ACS. */
async function run(b: ReturnType<typeof browser>, start: string, abort = false) {
  let res = await b(start)
  for (let i = 0; i < 10 && res.status === 303; i++) {
    const location = res.headers.get('location')!
    if (location.startsWith('https://app.example/')) {
      const id = new URL(location).searchParams.get('interaction')!
      const answer = await b(`/connect/interactions/${id}/${abort ? 'abort' : 'login'}`, { method: 'POST', headers: { authorization: 'Bearer user-1', 'content-type': 'application/json' }, body: '{}' })
      res = await b((await answer.json() as any).redirectTo)
    } else res = await b(location)
  }
  const html = await res.text()
  const field = (name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1]
  return { status: res.status, html, action: /action="([^"]+)"/.exec(html)?.[1], relayState: field('RelayState'), xml: field('SAMLResponse') && Buffer.from(field('SAMLResponse')!, 'base64').toString('utf8') }
}

const idpMeta = async () => samlify.IdentityProvider({ metadata: await (await fetch(`${issuer}/saml/metadata`)).text() }).entityMeta

describe('SAML identity provider', () => {
  it('publishes its metadata', async () => {
    const res = await fetch(`${issuer}/saml/metadata`)
    expect(res.headers.get('content-type')).toBe('application/samlmetadata+xml')
    const xml = await res.text()
    expect(xml).toContain(`entityID="${issuer}/saml/metadata"`)
    expect(xml).toContain('urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect')
  })

  it('signs a user in for an SP-initiated request and posts a signed assertion', async () => {
    const id = `_${randomBytes(16).toString('hex')}`
    const out = await run(browser(), redirect(authnRequest({ id })))
    expect(out.action).toBe('https://sp.example/saml/acs')
    expect(out.relayState).toBe('rs-1')
    const xml = out.xml!
    expect(samlify.SamlLib.verifySignature(xml, { metadata: await idpMeta() })[0]).toBe(true)
    expect(xml).toMatch(/<samlp:Response [^>]*ID="_[0-9a-f]{32}"/)
    expect(xml).toContain(`InResponseTo="${id}"`)
    expect(xml).toContain(':status:Success')
    expect(xml).toContain(`<saml:NameID Format="${SAML_NAME_ID_FORMATS.emailAddress}">user-1@example.com</saml:NameID>`)
    expect(xml).toContain(`<saml:Audience>${SP.entityId}</saml:Audience>`)
    expect(xml).toContain('ac:classes:PasswordProtectedTransport')
    expect(xml).toContain('AuthnInstant="2023-11-14T22:13:20Z"')
    expect(xml).toContain('Name="http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic"><saml:AttributeValue>User user-1</saml:AttributeValue>')

    // The same request again is a replay: refused on a page, never posted.
    const again = await browser()(redirect(authnRequest({ id })))
    expect(again.status).toBe(400)
  })

  it('posts back errors once the request is accepted', async () => {
    const statusOf = (xml: string) => [...xml.matchAll(/StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:(\w+)"/g)].map((m) => m[1])
    expect(statusOf((await run(browser(), redirect(authnRequest()), true)).xml!)).toEqual(['Responder', 'AuthnFailed'])
    expect(statusOf((await run(browser(), redirect(authnRequest({ extra: ' IsPassive="true"' })))).xml!)).toEqual(['Responder', 'NoPassive'])
    expect(statusOf((await run(browser(), redirect(authnRequest({ nameIdFormat: SAML_NAME_ID_FORMATS.persistent })))).xml!)).toEqual(['Requester', 'InvalidNameIDPolicy'])
  })

  it('takes requests over HTTP-POST too', async () => {
    const res = await browser()('/saml/sso', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ SAMLRequest: Buffer.from(authnRequest()).toString('base64'), RelayState: 'rs-2' }),
    })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toMatch(/^\/connect\/authorize\?client_id=https%3A%2F%2Fsp\.example%2Fsaml&/)

    // An SP that must sign: its enveloped signature is checked against its configured certificate.
    const unsigned = authnRequest().replace(`>${SP.entityId}<`, `>${SP3.entityId}<`)
    const signed = samlify.SamlLib.constructSAMLSignature({
      rawSamlMessage: unsigned, referenceTagXPath: "/*[local-name(.)='AuthnRequest']", privateKey: pem('PRIVATE KEY'), signingCert: pem('CERTIFICATE').replace(/-----[^-]+-----|\s/g, ''),
      signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', isBase64Output: false,
      signatureConfig: { prefix: 'ds', location: { reference: "/*[local-name(.)='AuthnRequest']/*[local-name(.)='Issuer']", action: 'after' } },
    })
    const postOf = (xml: string) => browser()('/saml/sso', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ SAMLRequest: Buffer.from(xml).toString('base64') }),
    })
    expect((await postOf(signed)).status).toBe(303)
    expect((await postOf(signed.replace('https://sp.example/saml/acs', 'https://evil.example/acs'))).status).toBe(400)
  })

  it('refuses requests it cannot trust on a page', async () => {
    const b = browser()
    expect((await b(redirect(authnRequest().replace(`>${SP.entityId}<`, `>${SP3.entityId}<`)))).status).toBe(400) // unsigned
    expect((await b(redirect(authnRequest().replace(`>${SP.entityId}<`, '>https://evil.example<')))).status).toBe(400)
    expect((await b(redirect(authnRequest().replace('https://sp.example/saml/acs', 'https://evil.example/acs')))).status).toBe(400)
    expect((await b(`/saml/sso?sp=${encodeURIComponent(SP.entityId)}`)).status).toBe(400)
  })

  it('runs IdP-initiated sign-in when the SP allows it, signing the response too', async () => {
    const out = await run(browser(), `/saml/sso?sp=${encodeURIComponent(SP2.entityId)}&RelayState=home`)
    expect(out.action).toBe('https://sp2.example/acs')
    expect(out.relayState).toBe('home')
    expect(out.xml).not.toContain('InResponseTo')
    expect(out.xml!.match(/<ds:Signature[ >]/g)).toHaveLength(2)
    expect(samlify.SamlLib.verifySignature(out.xml!, { metadata: await idpMeta(), requireMessageSignature: true })[0]).toBe(true)
    expect(out.xml).toContain(`<saml:NameID Format="${SAML_NAME_ID_FORMATS.persistent}">user-1</saml:NameID>`)
  })
})
