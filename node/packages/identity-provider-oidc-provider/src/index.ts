import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BlockList, isIP } from 'node:net'
import { PROBLEM_CONTENT_TYPE, problem } from '@leonardopottmayer/tars-core'
import { clientCertificates, clientIdMetadataUrls, metadataUrls } from '@leonardopottmayer/tars-identity-provider'
import type { Authenticator } from '@leonardopottmayer/tars-user-context'
import { createLocalJWKSet, type JWK, type JWTPayload, jwtVerify } from 'jose'
import Provider, { type Adapter, type AdapterPayload, type ClientMetadata, type Configuration, errors, type KoaContextWithOIDC } from 'oidc-provider'

export interface ConfiguredClient extends ClientMetadata {
  /** Skips the consent screen. Only a configured client can be first-party. */
  first_party?: boolean
}

export interface IdentityProviderOptions {
  /** `iss`: the provider's URL, with no path (the provider serves `/connect/...` and `/.well-known/...` at its root). */
  issuer: string
  /** The P-256 key that signs tokens (PKCS#8 or SEC1 PEM): the same key as the issuer of spec/tokens.md. */
  signingKey: { kid: string; privateKeyPem: string }
  /** Keys that sign the provider's cookies, newest first. */
  cookieKeys: string[]
  /** The application's pages, opened with `?interaction={id}` (login, consent) and for the device flow. */
  loginUrl: string
  consentUrl: string
  deviceUrl: string
  /** Who is signed in to the application, for `POST /connect/interactions/{id}/login`: usually `bearer(...)`. */
  authenticate: Authenticator
  /** The user's claims (`name`, `email`, …) for the ID token and UserInfo, or `undefined` for an unknown user. */
  findAccount(subject: string): Promise<Record<string, unknown> | undefined>
  /** `aud` of an access token requested without `resource`. Default `tars`. */
  defaultAudience?: string
  clients?: ConfiguredClient[]
  /** The application's scopes (`notes:read`, `mcp`), with what the consent screen says about each. */
  scopes?: { name: string; description: string }[]
  /** The resource servers a client may name in `resource`, and the scopes each one takes. */
  resources?: { uri: string; scopes: string[] }[]
  /** Where everything the provider keeps lives. Default `memoryAdapter`: one process, lost on restart. */
  adapter?: new (name: string) => Adapter
  /** Grant types a dynamically registered client may ask for. Default `authorization_code`, `refresh_token`. */
  registrationGrantTypes?: string[]
  /** Requires `Authorization: Bearer <token>` on dynamic registration. Default: open. */
  registrationAccessToken?: string
  /** Lets a Client ID Metadata Document live on a private address (tests, a LAN). Default false. */
  allowPrivateMetadataHosts?: boolean
  /** Reads the client certificate from the `Client-Cert` header (RFC 9440): only behind a proxy that strips it. */
  trustClientCertHeader?: boolean
  /** Last word on panva's configuration (lifetimes, features), applied before the provider is built. */
  configure?: (configuration: Configuration) => void
}

export const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token'
const INTERACTIONS = /^\/connect\/interactions\/([^/]+)(?:\/(login|consent|abort))?$/
const OIDC_SCOPES = ['openid', 'offline_access', 'profile', 'email']
const STANDARD_SCOPES: Record<string, string> = {
  openid: 'Sign you in',
  offline_access: 'Stay connected when you are away',
  profile: 'Your name and profile',
  email: 'Your email address',
}

/**
 * The identity provider of spec/identity-provider.md over panva's oidc-provider. `handler` serves every endpoint,
 * the interactions included, in the `(req, res)` shape: `node:http`, Express, or Fastify's raw request.
 */
export async function identityProvider(options: IdentityProviderOptions) {
  const { issuer, defaultAudience = 'tars', registrationGrantTypes = ['authorization_code', 'refresh_token'] } = options
  if (new URL(issuer).pathname !== '/') throw new TypeError('The issuer must have no path.')
  if (!options.cookieKeys.length) throw new TypeError('cookieKeys needs at least one key.')
  const key = createPrivateKey(options.signingKey.privateKeyPem)
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new TypeError('The signing key is not a P-256 key; ES256 needs P-256.')
  const jwk = { ...(key.export({ format: 'jwk' }) as JWK), kid: options.signingKey.kid, alg: 'ES256', use: 'sig' }
  const { d: _, ...publicJwk } = jwk
  const ownKeys = createLocalJWKSet({ keys: [publicJwk] })

  const Store = options.adapter ?? memoryAdapter()
  const consents = new Store('TarsConsent')
  const firstParty = new Set((options.clients ?? []).filter((c) => c.first_party).map((c) => c.client_id))
  const catalog = new Map(Object.entries(STANDARD_SCOPES))
  for (const s of options.scopes ?? []) catalog.set(s.name, s.description)
  const resources = new Map((options.resources ?? []).map((r) => [r.uri, r.scopes]))
  // panva wants a resource indicator to be an absolute URI, and the default audience (`tars`) needn't be one.
  const defaultResource = URL.canParse(defaultAudience) ? defaultAudience : `urn:tars:audience:${defaultAudience}`
  resources.set(defaultResource, [...(options.scopes ?? []).map((s) => s.name)])

  const resourceServer = (indicator: string) => {
    const scopes = resources.get(indicator)
    if (!scopes) throw new errors.InvalidTarget(`${indicator} is not a resource this provider knows.`)
    return { scope: scopes.join(' '), audience: indicator === defaultResource ? defaultAudience : indicator, accessTokenTTL: 900, accessTokenFormat: 'jwt' as const, jwt: { sign: { alg: 'ES256' as const } } }
  }

  const certificate = (ctx: KoaContextWithOIDC) => {
    if (options.trustClientCertHeader) return clientCertificates.fromHeader(ctx.get('client-cert') || undefined)
    const peer = (ctx.socket as { getPeerCertificate?: (detailed: boolean) => { raw?: Buffer } }).getPeerCertificate?.(true)
    return peer?.raw ? new X509Certificate(peer.raw) : undefined
  }

  const configuration: Configuration = {
    adapter: Store,
    clients: (options.clients ?? []).map(({ first_party: _, ...client }) => client),
    jwks: { keys: [jwk] },
    cookies: { keys: options.cookieKeys, short: { path: '/', httpOnly: true, sameSite: 'lax' } },
    routes: {
      authorization: '/connect/authorize',
      token: '/connect/token',
      introspection: '/connect/introspect',
      revocation: '/connect/revoke',
      userinfo: '/connect/userinfo',
      device_authorization: '/connect/device',
      code_verification: '/connect/verify',
      pushed_authorization_request: '/connect/par',
      registration: '/connect/register',
      jwks: '/.well-known/jwks.json',
    },
    scopes: OIDC_SCOPES,
    claims: {
      openid: ['sub'],
      profile: ['name', 'given_name', 'family_name', 'preferred_username', 'picture', 'locale', 'zoneinfo', 'updated_at'],
      email: ['email', 'email_verified'],
    },
    responseTypes: ['code'],
    // Access tokens always name a resource (the default audience at least), so UserInfo never accepts them: the ID token
    // carries the claims of the granted scopes.
    conformIdTokenClaims: false,
    pkce: { required: () => true },
    clientDefaults: { grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], id_token_signed_response_alg: 'ES256' },
    enabledJWA: {
      idTokenSigningAlgValues: ['ES256'],
      clientAuthSigningAlgValues: ['ES256'],
      dPoPSigningAlgValues: ['ES256'],
      requestObjectSigningAlgValues: ['ES256'],
      userinfoSigningAlgValues: ['ES256'],
      introspectionSigningAlgValues: ['ES256'],
      authorizationSigningAlgValues: ['ES256'],
    },
    clientAuthMethods: ['client_secret_basic', 'client_secret_post', 'private_key_jwt', 'tls_client_auth', 'self_signed_tls_client_auth', 'none'],
    ttl: {
      AccessToken: 900,
      AuthorizationCode: 60,
      ClientCredentials: 900,
      IdToken: 900,
      DeviceCode: 600,
      Interaction: 600,
      PushedAuthorizationRequest: 60,
      // ponytail: 30 days from issue; the 14-day idle limit is not enforced.
      RefreshToken: 30 * 24 * 3600,
      Session: 14 * 24 * 3600,
      Grant: 365 * 24 * 3600,
    },
    rotateRefreshToken: true,
    issueRefreshToken: async (_ctx, client, code) =>
      client.grantTypeAllowed('refresh_token') && (!code.scopes.has('openid') || code.scopes.has('offline_access')),
    async findAccount(_ctx, subject) {
      const claims = await options.findAccount(subject)
      return claims && { accountId: subject, claims: async () => ({ ...claims, sub: subject }) }
    },
    async extraTokenClaims(ctx, token) {
      if ((token as { gty?: string }).gty === 'token_exchange') return (token as { extra?: Record<string, unknown> }).extra
      const source = ctx.oidc.entities.AuthorizationCode ?? ctx.oidc.entities.RefreshToken ?? ctx.oidc.entities.DeviceCode
      return source ? { auth_time: source.authTime, amr: source.amr } : undefined
    },
    async loadExistingGrant(ctx) {
      const clientId = ctx.oidc.client!.clientId
      const accountId = ctx.oidc.session!.accountId!
      const remembered = (await consents.find(`${accountId} ${clientId}`)) as { grantId?: string } | undefined
      const grantId = ctx.oidc.result?.consent?.grantId ?? ctx.oidc.session!.grantIdFor(clientId) ?? remembered?.grantId
      const grant = grantId ? await ctx.oidc.provider.Grant.find(grantId) : undefined
      if (grant?.accountId === accountId && grant.clientId === clientId) return grant
      if (!firstParty.has(clientId)) return undefined
      const granted = new ctx.oidc.provider.Grant({ accountId, clientId })
      const requested = String(ctx.oidc.params!.scope ?? '')
      granted.addOIDCScope(requested)
      for (const indicator of Object.keys(ctx.oidc.resourceServers ?? {})) granted.addResourceScope(indicator, requested)
      await granted.save()
      return granted
    },
    interactions: {
      url: async (_ctx, interaction) =>
        `${interaction.prompt.name === 'login' ? options.loginUrl : options.consentUrl}?interaction=${interaction.uid}`,
    },
    extraClientMetadata: {
      properties: ['first_party'],
      validator(ctx, property, value, metadata) {
        // Runs for every client, registered or configured: the one hook that sees a registration's whole metadata.
        if (property !== 'first_party' || (ctx as KoaContextWithOIDC | undefined)?.oidc?.route !== 'registration') return
        if (value) throw new errors.InvalidClientMetadata('first_party is not available to registered clients.')
        const refused = (metadata.grant_types ?? []).filter((g) => !registrationGrantTypes.includes(g))
        if (refused.length) throw new errors.InvalidClientMetadata(`grant_types not allowed: ${refused.join(' ')}`)
      },
    },
    fetch: (url, init) => fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(5000) }),
    // @types/oidc-provider lags the library (dPoP wants a nonceSecret, introspection refuses `true`), so the features
    // block is checked by panva at startup instead of by the compiler.
    features: {
      devInteractions: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      introspection: { enabled: true },
      revocation: { enabled: true },
      clientCredentials: { enabled: true },
      dPoP: { enabled: true },
      pushedAuthorizationRequests: { enabled: true, requirePushedAuthorizationRequests: false },
      registration: {
        enabled: true,
        initialAccessToken: options.registrationAccessToken ?? false,
        idFactory: () => randomBytes(16).toString('hex'),
        secretFactory: () => randomBytes(32).toString('base64url'),
      },
      resourceIndicators: {
        enabled: true,
        defaultResource: async () => defaultResource,
        useGrantedResource: async () => true,
        getResourceServerInfo: async (_ctx: unknown, indicator: string) => resourceServer(indicator),
      },
      mTLS: {
        enabled: true,
        certificateBoundAccessTokens: true,
        tlsClientAuth: true,
        selfSignedTlsClientAuth: true,
        getCertificate: certificate,
        // The TLS terminator (or the proxy that set Client-Cert) checked the chain.
        certificateAuthorized: () => true,
        certificateSubjectMatches: (ctx: KoaContextWithOIDC, property: string, expected: string) =>
          property === 'tls_client_auth_subject_dn' && clientCertificates.subjectMatches(certificate(ctx)!, expected),
      },
      deviceFlow: {
        enabled: true,
        charset: 'base-20',
        mask: '****-****',
        // The application's device page takes the code; panva's own forms are submitted at once, never shown.
        async userCodeInputSource(ctx: KoaContextWithOIDC, form: string, _out: unknown, err: unknown) {
          if (err || !ctx.query.user_code) return void ctx.redirect(options.deviceUrl + (err ? '?error=invalid_user_code' : ''))
          autoSubmit(ctx, form)
        },
        async userCodeConfirmSource(ctx: KoaContextWithOIDC, form: string) {
          autoSubmit(ctx, form.replace('</form>', '<input type="hidden" name="confirm" value="yes"></form>'))
        },
        async successSource(ctx: KoaContextWithOIDC) {
          ctx.redirect(`${options.deviceUrl}?result=approved`)
        },
      },
      clientIdMetadataDocument: {
        enabled: true,
        ack: 'draft-03',
        cacheDuration: { min: 300, max: 86400 },
        allowFetch: async (_ctx: unknown, clientId: string) =>
          clientIdMetadataUrls.isValid(clientId) && (options.allowPrivateMetadataHosts || (await isPublicHost(new URL(clientId).hostname))),
      },
    } as never,
    async renderError(ctx, out) {
      // A device flow refused or abandoned at the interaction goes back to the device page.
      if (ctx.oidc?.route === 'device_resume') return void ctx.redirect(`${options.deviceUrl}?error=${encodeURIComponent(out.error)}`)
      ctx.type = 'json'
      ctx.body = out
    },
  }
  options.configure?.(configuration)

  const provider = new Provider(issuer, configuration)
  provider.proxy = true

  provider.registerGrantType(
    TOKEN_EXCHANGE,
    async (ctx) => {
      const { params, client } = ctx.oidc as unknown as { params: Record<string, string | undefined>; client: InstanceType<Provider['Client']> }
      const verify = async (token: string | undefined, name: string) => {
        try {
          return (await jwtVerify(token ?? '', ownKeys, { issuer, typ: 'at+jwt', algorithms: ['ES256'] })).payload
        } catch {
          throw new errors.InvalidGrant(`${name} is not a valid access token of this provider.`)
        }
      }
      if (params.subject_token_type !== ACCESS_TOKEN_TYPE) throw new errors.InvalidRequest(`subject_token_type must be ${ACCESS_TOKEN_TYPE}.`)
      const subject = await verify(params.subject_token, 'subject_token')
      const actor = params.actor_token ? await verify(params.actor_token, 'actor_token') : undefined
      // panva has already put the default resource in `resource` when the request named none.
      const target = params.audience && params.resource === defaultResource ? params.audience : String(params.resource)
      const info = resourceServer(target)
      const held = String(subject.scope ?? '').split(' ')
      const asked = params.scope ? params.scope.split(' ') : held
      const scope = asked.filter((s) => held.includes(s) && info.scope.split(' ').includes(s)).join(' ')
      const act: JWTPayload = { client_id: client.clientId, ...(actor ? { sub: actor.sub } : {}), ...(subject.act ? { act: subject.act } : {}) }
      const token = new ctx.oidc.provider.AccessToken({
        accountId: subject.sub,
        client,
        gty: 'token_exchange',
        scope: scope || undefined,
        extra: { act, auth_time: subject.auth_time, amr: subject.amr },
      } as never)
      token.resourceServer = new ctx.oidc.provider.ResourceServer(target, info)
      ctx.oidc.entity('AccessToken', token)
      const value = await token.save()
      ctx.body = { access_token: value, issued_token_type: ACCESS_TOKEN_TYPE, token_type: token.tokenType, expires_in: token.expiration, scope: token.scope }
    },
    ['subject_token', 'subject_token_type', 'actor_token', 'actor_token_type', 'resource', 'audience', 'scope'],
  )

  const callback = provider.callback()
  const oauthMetadata = new URL(metadataUrls.authorizationServer(issuer)).pathname

  const interactions = async (req: IncomingMessage, res: ServerResponse, id: string, action: string | undefined) => {
    const reply = (status: number, body: unknown, type = 'application/json') =>
      void res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }).end(JSON.stringify(body))
    const fail = (status: number, code: string, detail: string) => reply(status, problem({ status, code, detail }), PROBLEM_CONTENT_TYPE)
    let interaction: Awaited<ReturnType<Provider['interactionDetails']>>
    try {
      interaction = await provider.interactionDetails(req, res)
    } catch {
      return fail(404, 'Tars.IdentityProvider.InteractionNotFound', 'The interaction does not exist, expired, or belongs to another browser.')
    }
    if (interaction.uid !== id || (action === undefined) !== (req.method === 'GET'))
      return fail(404, 'Tars.IdentityProvider.InteractionNotFound', 'The interaction does not exist, expired, or belongs to another browser.')

    const params = interaction.params as Record<string, string | string[] | undefined>
    const requested = String(params.scope ?? '').split(' ').filter(Boolean)
    const details = interaction.prompt.details as { missingOIDCScope?: string[]; missingResourceScopes?: Record<string, string[]> }
    const finish = async (result: Record<string, unknown>) =>
      reply(200, { redirectTo: await provider.interactionResult(req, res, result, { mergeWithLastSubmission: !('error' in result) }) })

    if (action === undefined) {
      const client = await provider.Client.find(String(params.client_id))
      const newScopes = [...new Set([...(details.missingOIDCScope ?? []), ...Object.values(details.missingResourceScopes ?? {}).flat()])]
      return reply(200, {
        id,
        prompt: interaction.prompt.name,
        client: { client_id: params.client_id, client_name: client?.clientName, client_uri: client?.clientUri, logo_uri: client?.logoUri },
        scopes: requested.map((name) => ({ name, description: catalog.get(name) ?? name })),
        newScopes,
        resources: [params.resource ?? []].flat(),
      })
    }
    if (action === 'abort') return finish({ error: 'access_denied', error_description: 'The user refused.' })
    if (action === 'login') {
      let user: Awaited<ReturnType<Authenticator>>
      try {
        user = await options.authenticate((name) => [req.headers[name.toLowerCase()]].flat()[0])
      } catch {
        user = undefined
      }
      if (!user) return fail(401, 'Tars.IdentityProvider.LoginRequired', 'Sign in to the application first.')
      const claims = user.claims as JWTPayload & { auth_time?: number; amr?: string[] }
      return finish({ login: { accountId: user.id, ts: claims.auth_time ?? claims.iat, amr: claims.amr } })
    }

    const body = await readJson(req)
    const granted = Array.isArray(body?.scopes) ? body.scopes.map(String) : []
    if (granted.some((s: string) => !requested.includes(s)))
      return fail(400, 'Tars.IdentityProvider.InvalidScopes', 'A granted scope was not requested.')
    const accountId = interaction.session!.accountId
    const clientId = String(params.client_id)
    const grant = (interaction.grantId && (await provider.Grant.find(interaction.grantId))) || new provider.Grant({ accountId, clientId })
    grant.addOIDCScope(granted.filter((s: string) => OIDC_SCOPES.includes(s)).join(' '))
    for (const [indicator, missing] of Object.entries(details.missingResourceScopes ?? {}))
      grant.addResourceScope(indicator, missing.filter((s) => granted.includes(s)).join(' '))
    const grantId = await grant.save()
    await consents.upsert(`${accountId} ${clientId}`, { grantId }, 365 * 24 * 3600)
    return finish({ consent: { grantId } })
  }

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0]!
    // RFC 8414 asks for the same document at its own well-known path.
    if (path === oauthMetadata) req.url = '/.well-known/openid-configuration'
    const match = INTERACTIONS.exec(path)
    if (!match) return callback(req, res)
    interactions(req, res, match[1]!, match[2]).catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(500).end()
      console.error(error)
    })
  }

  return { provider, handler }
}

function autoSubmit(ctx: KoaContextWithOIDC, form: string) {
  ctx.type = 'html'
  ctx.body = `<!DOCTYPE html><html><body onload="document.forms[0].submit()">${form}<noscript><button form="op.deviceInputForm">Continue</button></noscript></body></html>`
}

const readJson = async (req: IncomingMessage) => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 16 * 1024) return undefined
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    return undefined
  }
}

const nonPublic = new BlockList()
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const)
  nonPublic.addSubnet(net, prefix, 'ipv4')
for (const [net, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) nonPublic.addSubnet(net, prefix, 'ipv6')

/** Whether every address the host resolves to is public: no fetching a client document from the provider's own network. */
// ponytail: resolves before the fetch, which resolves again; a DNS rebinding in between gets through. Pin the address in
// a custom dispatcher if that matters.
export async function isPublicHost(host: string) {
  const name = host.replace(/^\[|\]$/g, '')
  const addresses = isIP(name) ? [{ address: name, family: isIP(name) }] : await lookup(name, { all: true }).catch(() => [])
  return (
    addresses.length > 0 &&
    addresses.every(({ address }) => {
      const ip = address.replace(/^::ffff:(?=\d+\.)/i, '') // IPv4-mapped IPv6 is the IPv4 address
      return !nonPublic.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')
    })
  )
}

/** panva's adapter in memory, for one process, tests and development. */
// ponytail: expired entries are dropped when read, never swept.
export function memoryAdapter(now: () => number = Date.now) {
  const entries = new Map<string, { payload: AdapterPayload; expiresAt: number }>()
  const index = new Map<string, string>()
  return class MemoryAdapter implements Adapter {
    constructor(readonly name: string) {}
    key = (id: string) => `${this.name}:${id}`
    async upsert(id: string, payload: AdapterPayload, expiresIn: number) {
      entries.set(this.key(id), { payload, expiresAt: now() + expiresIn * 1000 })
      if (payload.grantId) index.set(`grant:${payload.grantId}:${this.key(id)}`, this.key(id))
      if (payload.userCode) index.set(`user:${payload.userCode}`, this.key(id))
      if (payload.uid) index.set(`uid:${this.name}:${payload.uid}`, this.key(id))
    }
    async find(id: string) {
      return read(this.key(id))
    }
    findByUserCode = async (userCode: string) => read(index.get(`user:${userCode}`))
    findByUid = async (uid: string) => read(index.get(`uid:${this.name}:${uid}`))
    async consume(id: string) {
      const entry = entries.get(this.key(id))
      if (entry) entry.payload.consumed = Math.floor(now() / 1000)
    }
    async destroy(id: string) {
      entries.delete(this.key(id))
    }
    async revokeByGrantId(grantId: string) {
      for (const [k, target] of index) if (k.startsWith(`grant:${grantId}:`)) entries.delete(target)
    }
  }

  function read(key: string | undefined) {
    const entry = key ? entries.get(key) : undefined
    if (!entry) return undefined
    if (entry.expiresAt > now()) return entry.payload
    entries.delete(key!)
    return undefined
  }
}

