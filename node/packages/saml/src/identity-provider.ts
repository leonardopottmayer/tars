import { X509Certificate } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { memoryAdapter } from '@leonardopottmayer/tars-identity-provider-oidc-provider'
import * as samlify from 'samlify'
import { requestAcceptor } from './accept.js'
import { PATHS, SAML_NAME_ID_FORMATS } from './constants.js'
import type { SamlOptions, SamlServiceProvider } from './options.js'
import { refuse } from './pages.js'
import { decode, inflate, parseAuthnRequest, SAML_ALGORITHMS, type SamlAuthnRequest, verifyRedirectSignature } from './requests.js'
import { responseBuilder } from './response.js'
import { defaultAcs } from './service-providers.js'
import { type Pending, signInFlow } from './sign-in.js'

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

  const response = responseBuilder(options, { entityId, signatureAlgorithm, certificate, now })
  const accept = requestAcceptor(options, { sps, ssoUrl, seen, now })
  const { begin, finish } = signInFlow(options, { provider, issuer, sps, pending, response, now })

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
