import type { X509Certificate } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { JWK } from 'jose'
import { type Configuration, errors, type KoaContextWithOIDC } from 'oidc-provider'
import type { TarsAdapter } from './adapter.js'
import { hashClientSecret } from './client-secrets.js'
import { CLAIMS, interactionId, OIDC_SCOPES } from './constants.js'
import { features } from './features.js'
import type { IdentityProviderOptions } from './options.js'
import type { ResourceServer } from './resources.js'

/** panva's configuration for spec/identity-provider.md. */
export function buildConfiguration(
  options: IdentityProviderOptions,
  { Store, jwk, consents, registrationGrantTypes, defaultResource, resourceServer, certificateOf }: {
    Store: new (name: string) => TarsAdapter
    jwk: JWK
    consents: TarsAdapter
    registrationGrantTypes: string[]
    defaultResource: string
    resourceServer: ResourceServer
    certificateOf: (req: IncomingMessage) => X509Certificate | undefined
  },
) {
  const firstParty = new Set((options.clients ?? []).filter((c) => c.first_party).map((c) => c.client_id))
  const certificate = (ctx: KoaContextWithOIDC) => certificateOf(ctx.req)

  const configuration: Configuration = {
    adapter: Store,
    clients: (options.clients ?? []).map(({ first_party: _, ...client }) =>
      client.client_secret ? { ...client, client_secret: hashClientSecret(client.client_secret) } : client,
    ),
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
    claims: CLAIMS,
    responseTypes: ['code'],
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
      // 14 days without use, and never past 30 days from the first token of the family (iiat survives rotation).
      RefreshToken: (_ctx, token) => Math.max(0, Math.min(14 * 24 * 3600, (token.iiat ?? token.iat ?? Math.floor(Date.now() / 1000)) + 30 * 24 * 3600 - Math.floor(Date.now() / 1000))),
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
      const grantId = ctx.oidc.result?.consent?.grantId ?? ctx.oidc.session!.grantIdFor(clientId)
      const grant = grantId ? await ctx.oidc.provider.Grant.find(grantId) : undefined
      if (grant?.accountId === accountId && grant.clientId === clientId) return grant

      // A new grant holds what the user consented to before (everything, for a first-party client); panva asks for the rest.
      const remembered = (await consents.find(`${accountId} ${clientId}`)) as { scopes?: string[] } | undefined
      if (!remembered && !firstParty.has(clientId)) return undefined

      const granted = new ctx.oidc.provider.Grant({ accountId, clientId })
      const requested = String(ctx.oidc.params!.scope ?? '').split(' ')
      const scope = requested.filter((s) => firstParty.has(clientId) || remembered!.scopes?.includes(s)).join(' ')
      granted.addOIDCScope(scope)
      for (const indicator of Object.keys(ctx.oidc.resourceServers ?? {})) granted.addResourceScope(indicator, scope)
      await granted.save()

      return granted
    },
    interactions: {
      url: async (_ctx, interaction) =>
        `${interaction.prompt.name === 'login' ? options.loginUrl : options.consentUrl}?interaction=${interactionId(interaction.uid)}`,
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
    // panva hands over a dispatcher that refuses a connection to a special-use address once the socket is open, so a DNS
    // answer that changes after isPublicHost can't reach the provider's network. A private metadata host needs it off,
    // for every fetch (metadata documents, jwks_uri).
    fetch: (url, init) =>
      fetch(url, { ...init, ...(options.allowPrivateMetadataHosts ? { dispatcher: undefined } : {}), redirect: 'manual', signal: AbortSignal.timeout(5000) } as RequestInit),
    features: features(options, { defaultResource, resourceServer, certificate }),
    async renderError(ctx, out) {
      // A device flow refused or abandoned at the interaction goes back to the device page.
      if (ctx.oidc?.route === 'device_resume') return void ctx.redirect(`${options.deviceUrl}?error=${encodeURIComponent(out.error)}`)
      ctx.type = 'json'
      ctx.body = out
    },
  }

  return configuration
}
