import { randomBytes, X509Certificate } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { type ConfiguredClient, type identityProvider, type IdentityProviderOptions, memoryAdapter } from '@leonardopottmayer/tars-identity-provider-oidc-provider'
import * as samlify from 'samlify'
import { decode, inflate, parseAuthnRequest, SAML_ALGORITHMS, type SamlAuthnRequest, verifyRedirectSignature } from './requests.js'

export * from './requests.js'

export const SAML_NAME_ID_FORMATS = {
  persistent: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
  emailAddress: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  unspecified: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
} as const

export interface SamlServiceProvider {
  entityId: string
  /** What the login page shows. */
  displayName?: string
  /** One is the default: the one marked, else the first. */
  assertionConsumerServices: { url: string; index: number; isDefault?: boolean }[]
  /** Default persistent. */
  nameIdFormat?: string
  /** The claims sent as attributes, and each one's name (the claim's own name unless renamed). */
  attributes?: Record<string, string>
  requireSignedRequests?: boolean
  /** PEM: needed when requests must be signed. */
  signingCertificatePem?: string
  /** Signs the Response too; the Assertion is always signed. */
  signResponse?: boolean
  /** IdP-initiated sign-in (`GET /saml/sso?sp=<entityId>`). Default off. */
  allowIdpInitiated?: boolean
}

export interface SamlOptions {
  /** The OpenID Connect provider (`identityProvider(...).provider`): the login runs through its interactions. */
  provider: Awaited<ReturnType<typeof identityProvider>>['provider']
  /** The provider's issuer, with no path. */
  issuer: string
  /** The user's claims, as for the provider; `undefined` refuses the sign-in (`RequestDenied`). */
  findAccount(subject: string): Promise<Record<string, unknown> | undefined>
  /** The identity provider's SAML certificate and key (PEM): RSA 2048 unless every SP takes ECDSA. */
  signingCertificatePem: string
  signingKeyPem: string
  /** Default rsa-sha256. */
  signatureAlgorithm?: string
  wantAuthnRequestsSigned?: boolean
  serviceProviders: SamlServiceProvider[]
  /** Where pending requests live between the request and the login; the provider's adapter. Default in memory. */
  adapter?: IdentityProviderOptions['adapter']
  now?: () => number
}

const PATHS = { metadata: '/saml/metadata', sso: '/saml/sso', callback: '/saml/callback' }
const STATUS = 'urn:oasis:names:tc:SAML:2.0:status:'
const CONTEXTS = {
  password: 'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport',
  unspecified: 'urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified',
}
const RESPONSE_LIFETIME = 300
const CLOCK_SKEW = 60
const REQUEST_LIFETIME = 180

/**
 * The provider clients the service providers sign in through: add them to `identityProvider`'s `clients`. Each is
 * first-party (an SP is configured by the application, which decided for its users: no consent screen).
 */
export const samlClients = (issuer: string, serviceProviders: SamlServiceProvider[]): ConfiguredClient[] =>
  serviceProviders.map((sp) => ({
    client_id: sp.entityId,
    client_name: sp.displayName ?? sp.entityId,
    redirect_uris: [issuer + PATHS.callback],
    response_types: ['code'],
    grant_types: ['authorization_code'],
    token_endpoint_auth_method: 'none',
    first_party: true,
  }))

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const newId = () => `_${randomBytes(16).toString('hex')}`
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

interface Pending {
  sp: string
  acs: string
  requestId?: string
  relayState?: string
  nameIdFormat: string
}

/**
 * The SAML 2.0 identity provider of spec/saml.md, in the `(req, res, next)` shape: `/saml/metadata`, `/saml/sso`, and
 * `/saml/callback`, where the provider's authorization flow (login through an interaction) comes back.
 */
export function samlIdentityProvider(options: SamlOptions) {
  const { provider, issuer, now = Date.now, signatureAlgorithm = SAML_ALGORITHMS.rsaSha256 } = options
  const entityId = issuer + PATHS.metadata
  const ssoUrl = issuer + PATHS.sso
  new X509Certificate(options.signingCertificatePem)
  const sps = new Map(options.serviceProviders.map((sp) => [sp.entityId, sp]))
  for (const sp of sps.values()) {
    if (!sp.assertionConsumerServices.length) throw new TypeError(`${sp.entityId} needs an Assertion Consumer Service.`)
    if (sp.requireSignedRequests && !sp.signingCertificatePem) throw new TypeError(`${sp.entityId} requires signed requests but has no certificate.`)
  }
  const Store = options.adapter ?? memoryAdapter(now)
  const pending = new Store('TarsSamlRequest')
  const seen = new Store('TarsSamlRequestId')
  const certificate = options.signingCertificatePem.replace(/-----[^-]+-----|\s/g, '')

  const metadata = samlify
    .IdentityProvider({
      entityID: entityId,
      signingCert: options.signingCertificatePem,
      wantAuthnRequestsSigned: !!options.wantAuthnRequestsSigned,
      nameIDFormat: Object.values(SAML_NAME_ID_FORMATS),
      singleSignOnService: [
        { Binding: samlify.Constants.namespace.binding.redirect, Location: ssoUrl },
        { Binding: samlify.Constants.namespace.binding.post, Location: ssoUrl },
      ],
    })
    .getMetadata()

  const sign = (message: string, element: 'Assertion' | 'Response') => {
    const path = element === 'Assertion' ? "/*[local-name(.)='Response']/*[local-name(.)='Assertion']" : "/*[local-name(.)='Response']"
    return samlify.SamlLib.constructSAMLSignature({
      rawSamlMessage: message,
      referenceTagXPath: path,
      privateKey: options.signingKeyPem,
      signatureAlgorithm,
      signingCert: certificate,
      isBase64Output: false,
      signatureConfig: { prefix: 'ds', location: { reference: `${path}/*[local-name(.)='Issuer']`, action: 'after' } },
      transformationAlgorithms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
    })
  }

  /** The Response: a signed assertion for `subject`, or only a status when `error` says why not. */
  const response = (p: Pending, sp: SamlServiceProvider, outcome: { error: [string, string] } | { nameId: string; authTime: number; amr: string[]; claims: Record<string, unknown> }) => {
    const at = now()
    const inResponseTo = p.requestId ? ` InResponseTo="${xml(p.requestId)}"` : ''
    const head = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${newId()}" Version="2.0" IssueInstant="${iso(at)}" Destination="${xml(p.acs)}"${inResponseTo}><saml:Issuer>${xml(entityId)}</saml:Issuer>`
    if ('error' in outcome) {
      const [top, second] = outcome.error
      return `${head}<samlp:Status><samlp:StatusCode Value="${STATUS}${top}"><samlp:StatusCode Value="${STATUS}${second}"/></samlp:StatusCode></samlp:Status></samlp:Response>`
    }
    const expires = iso(at + RESPONSE_LIFETIME * 1000)
    const attributes = Object.entries(sp.attributes ?? {}).flatMap(([claim, name]) => {
      const value = outcome.claims[claim]
      if (value === undefined || value === null) return []
      return [`<saml:Attribute Name="${xml(name)}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">${[value].flat().map((v) => `<saml:AttributeValue>${xml(String(v))}</saml:AttributeValue>`).join('')}</saml:Attribute>`]
    })
    const context = outcome.amr.length === 1 && outcome.amr[0] === 'pwd' ? CONTEXTS.password : CONTEXTS.unspecified
    const assertion =
      `<saml:Assertion ID="${newId()}" Version="2.0" IssueInstant="${iso(at)}"><saml:Issuer>${xml(entityId)}</saml:Issuer>` +
      `<saml:Subject><saml:NameID Format="${xml(p.nameIdFormat)}">${xml(outcome.nameId)}</saml:NameID>` +
      `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${expires}" Recipient="${xml(p.acs)}"${inResponseTo}/></saml:SubjectConfirmation></saml:Subject>` +
      `<saml:Conditions NotBefore="${iso(at - CLOCK_SKEW * 1000)}" NotOnOrAfter="${expires}"><saml:AudienceRestriction><saml:Audience>${xml(sp.entityId)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
      `<saml:AuthnStatement AuthnInstant="${iso(outcome.authTime * 1000)}" SessionIndex="${newId()}"><saml:AuthnContext><saml:AuthnContextClassRef>${context}</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
      (attributes.length ? `<saml:AttributeStatement>${attributes.join('')}</saml:AttributeStatement>` : '') +
      `</saml:Assertion>`
    const signed = sign(`${head}<samlp:Status><samlp:StatusCode Value="${STATUS}Success"/></samlp:Status>${assertion}</samlp:Response>`, 'Assertion')
    return sp.signResponse ? sign(signed, 'Response') : signed
  }

  const post = (res: ServerResponse, acs: string, samlResponse: string, relayState?: string) => {
    const field = (name: string, value: string) => `<input type="hidden" name="${name}" value="${xml(value)}">`
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(
      `<!DOCTYPE html><html><body onload="document.forms[0].submit()"><form method="post" action="${xml(acs)}">` +
        field('SAMLResponse', Buffer.from(samlResponse).toString('base64')) + (relayState === undefined ? '' : field('RelayState', relayState)) +
        `<noscript><button>Continue</button></noscript></form></body></html>`,
    )
  }
  const refuse = (res: ServerResponse, detail: string) => void res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end(`SAML request refused: ${detail}`)

  /** Checks an accepted-or-not request; anything wrong here is refused on a page, never posted to an ACS URL not yet trusted. */
  const accept = async (request: SamlAuthnRequest, signatureValid: (sp: SamlServiceProvider) => boolean) => {
    const sp = sps.get(request.issuer)
    if (!sp) throw new Error('unknown service provider')
    const acs = request.assertionConsumerServiceUrl !== undefined
      ? sp.assertionConsumerServices.find((a) => a.url === request.assertionConsumerServiceUrl)
      : request.assertionConsumerServiceIndex !== undefined
        ? sp.assertionConsumerServices.find((a) => a.index === request.assertionConsumerServiceIndex)
        : defaultAcs(sp)
    if (!acs) throw new Error('unknown Assertion Consumer Service')
    if (request.destination !== undefined && request.destination !== ssoUrl) throw new Error('wrong Destination')
    if (Math.abs(now() - request.issueInstant.getTime()) > REQUEST_LIFETIME * 1000) throw new Error('IssueInstant out of range')
    if ((sp.requireSignedRequests || options.wantAuthnRequestsSigned) && !signatureValid(sp)) throw new Error('missing or invalid signature')
    // Atomic: of two racing copies of one request, one is accepted. A copy older than the lifetime was refused above.
    if (!(await seen.insertOnce(`${request.issuer}:${request.id}`, {}, REQUEST_LIFETIME * 2))) throw new Error('replayed request')
    return { sp, acs: acs.url }
  }

  const begin = async (res: ServerResponse, p: Pending, prompt?: 'login' | 'none') => {
    const sp = sps.get(p.sp)!
    const allowed = sp.nameIdFormat ?? SAML_NAME_ID_FORMATS.persistent
    if (p.nameIdFormat !== allowed && p.nameIdFormat !== SAML_NAME_ID_FORMATS.unspecified)
      return post(res, p.acs, response(p, sp, { error: ['Requester', 'InvalidNameIDPolicy'] }), p.relayState)
    p.nameIdFormat = allowed
    const state = randomBytes(16).toString('hex')
    await pending.upsert(state, { ...p }, 600)
    const query = new URLSearchParams({
      client_id: sp.entityId, response_type: 'code', redirect_uri: issuer + PATHS.callback, scope: 'openid', state,
      // The code is read in place, never exchanged: PKCE is there because the provider wants it on every request.
      code_challenge: randomBytes(32).toString('base64url'), code_challenge_method: 'S256', ...(prompt ? { prompt } : {}),
    })
    res.writeHead(303, { location: `/connect/authorize?${query}` }).end()
  }

  const finish = async (res: ServerResponse, url: URL) => {
    const state = url.searchParams.get('state') ?? ''
    const p = (await pending.find(state)) as Pending | undefined
    if (!p) return refuse(res, 'unknown or expired sign-in')
    await pending.destroy(state)
    const sp = sps.get(p.sp)!
    const fail = (error: [string, string]) => post(res, p.acs, response(p, sp, { error }), p.relayState)
    const error = url.searchParams.get('error')
    if (error) return fail(['Responder', error === 'access_denied' ? 'AuthnFailed' : error === 'login_required' || error === 'interaction_required' ? 'NoPassive' : 'RequestDenied'])
    const code = await provider.AuthorizationCode.find(url.searchParams.get('code') ?? '')
    if (!code?.accountId || code.clientId !== sp.entityId) return refuse(res, 'invalid code')
    await code.destroy()
    const claims = await options.findAccount(code.accountId)
    if (!claims) return fail(['Responder', 'RequestDenied'])
    const nameId = p.nameIdFormat === SAML_NAME_ID_FORMATS.emailAddress ? claims.email : code.accountId
    if (typeof nameId !== 'string') return fail(['Responder', 'InvalidNameIDPolicy'])
    post(res, p.acs, response(p, sp, { nameId, authTime: code.authTime ?? Math.floor(now() / 1000), amr: code.amr ?? [], claims }), p.relayState)
  }

  return async (req: IncomingMessage, res: ServerResponse, next?: () => void) => {
    const raw = req.url ?? '/'
    const url = new URL(raw, issuer)
    if (url.pathname === PATHS.metadata && req.method === 'GET')
      return void res.writeHead(200, { 'content-type': 'application/samlmetadata+xml' }).end(metadata)
    if (url.pathname === PATHS.callback && req.method === 'GET') return finish(res, url)
    if (url.pathname !== PATHS.sso) return next?.()

    if (req.method === 'GET' && url.searchParams.has('sp')) {
      const sp = sps.get(url.searchParams.get('sp')!)
      if (!sp?.allowIdpInitiated) return refuse(res, 'IdP-initiated sign-in is off for this service provider')
      const relayState = url.searchParams.get('RelayState') ?? undefined
      return begin(res, { sp: sp.entityId, acs: defaultAcs(sp).url, relayState, nameIdFormat: sp.nameIdFormat ?? SAML_NAME_ID_FORMATS.persistent })
    }

    let fields: URLSearchParams
    let request: SamlAuthnRequest
    let signatureValid: (sp: SamlServiceProvider) => boolean
    try {
      if (req.method === 'GET') {
        fields = url.searchParams
        request = parseAuthnRequest(inflate(fields.get('SAMLRequest') ?? ''))
        const query = raw.slice(raw.indexOf('?') + 1)
        signatureValid = (sp) => verifyRedirectSignature(query, sp.signingCertificatePem!)
      } else if (req.method === 'POST') {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        fields = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
        const body = decode(fields.get('SAMLRequest') ?? '')
        request = parseAuthnRequest(body)
        signatureValid = (sp) => {
          try {
            return samlify.SamlLib.verifySignature(body, {
              metadata: samlify.ServiceProvider({ entityID: sp.entityId, signingCert: sp.signingCertificatePem }).entityMeta,
              allowedSignatureAlgorithms: Object.values(SAML_ALGORITHMS),
              requireMessageSignature: true,
            })[0]
          } catch {
            return false
          }
        }
      } else return void res.writeHead(405, { allow: 'GET, POST' }).end()
    } catch (e) {
      return refuse(res, (e as Error).message)
    }

    let accepted: Awaited<ReturnType<typeof accept>>
    try {
      accepted = await accept(request, signatureValid)
    } catch (e) {
      return refuse(res, (e as Error).message)
    }
    const p: Pending = {
      sp: accepted.sp.entityId, acs: accepted.acs, requestId: request.id,
      relayState: fields.get('RelayState') ?? undefined, nameIdFormat: request.nameIdFormat ?? SAML_NAME_ID_FORMATS.unspecified,
    }
    await begin(res, p, request.isPassive ? 'none' : request.forceAuthn ? 'login' : undefined)
  }
}

const defaultAcs = (sp: SamlServiceProvider) => sp.assertionConsumerServices.find((a) => a.isDefault) ?? sp.assertionConsumerServices[0]!
