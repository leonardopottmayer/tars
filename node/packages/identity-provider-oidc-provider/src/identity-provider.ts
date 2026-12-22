import type { IncomingMessage, ServerResponse } from 'node:http'
import { metadataUrls } from '@leonardopottmayer/tars-identity-provider'
import Provider from 'oidc-provider'
import { certificateReader } from './certificates.js'
import { hashingClientSecrets } from './client-secrets.js'
import { buildConfiguration } from './configuration.js'
import { CONSENT_MODEL, INTERACTIONS } from './constants.js'
import { interactionsHandler } from './interactions.js'
import { signingKeys } from './keys.js'
import { memoryAdapter } from './memory-adapter.js'
import type { IdentityProviderOptions } from './options.js'
import { adjustProvider } from './provider-adjustments.js'
import { resourceServers } from './resources.js'
import { registerTokenExchange } from './token-exchange.js'
import { userinfoHandler } from './userinfo.js'

/**
 * The identity provider of spec/identity-provider.md over panva's oidc-provider. `handler` serves every endpoint,
 * the interactions included, in the `(req, res)` shape: `node:http`, Express, or Fastify's raw request.
 */
export async function identityProvider(options: IdentityProviderOptions) {
  const { issuer, defaultAudience = 'tars', registrationGrantTypes = ['authorization_code', 'refresh_token'] } = options
  if (new URL(issuer).pathname !== '/') throw new TypeError('The issuer must have no path.')
  if (!options.cookieKeys.length) throw new TypeError('cookieKeys needs at least one key.')

  const { jwk, published, ownKeys } = signingKeys(options)

  const Base = options.adapter ?? memoryAdapter()
  const Store = hashingClientSecrets(Base)
  const consents = new Store(CONSENT_MODEL)
  const replays = new Store('TarsDpopProof')
  const grants = new Store('Grant')
  const { defaultResource, resourceServer } = resourceServers(options, defaultAudience)
  const certificateOf = certificateReader(options)

  const configuration = buildConfiguration(options, { Store, jwk, consents, registrationGrantTypes, defaultResource, resourceServer, certificateOf })
  options.configure?.(configuration)

  const provider = new Provider(issuer, configuration)
  provider.proxy = true
  adjustProvider(provider)
  registerTokenExchange(provider, { issuer, ownKeys, defaultResource, resourceServer })

  const callback = provider.callback()
  const oauthMetadata = new URL(metadataUrls.authorizationServer(issuer)).pathname

  const interactions = interactionsHandler(provider, options, consents)
  const userinfo = userinfoHandler(options, { ownKeys, replays, grants, certificateOf })

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0]!
    // RFC 8414 asks for the same document at its own well-known path.
    if (path === oauthMetadata) req.url = '/.well-known/openid-configuration'

    if (path === '/.well-known/jwks.json' && req.method === 'GET')
      return void res.writeHead(200, { 'content-type': 'application/jwk-set+json', 'cache-control': 'public, max-age=300' }).end(JSON.stringify({ keys: published }))

    const match = INTERACTIONS.exec(path)
    const work = match ? interactions(req, res, match[1]!, match[2]) : path === '/connect/userinfo' ? userinfo(req, res) : undefined
    if (!work) return callback(req, res)

    work.catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(500).end()
      console.error(error)
    })
  }

  /** Forgets the scopes the user granted the client and revokes what it was issued for the user: grants, refresh tokens. */
  const revokeConsent = async (subject: string, clientId: string) => {
    await consents.destroy(`${subject} ${clientId}`)
    await consents.revokeByAccountAndClient(subject, clientId)
  }

  /** Deletes expired codes, tokens, sessions and the rest: run it on a schedule. */
  const prune = () => consents.prune()

  return { provider, handler, revokeConsent, prune }
}
