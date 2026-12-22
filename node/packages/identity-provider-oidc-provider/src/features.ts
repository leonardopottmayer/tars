import type { X509Certificate } from 'node:crypto'
import { randomBytes } from 'node:crypto'
import { clientCertificates, clientIdMetadataUrls } from '@leonardopottmayer/tars-identity-provider'
import type { KoaContextWithOIDC } from 'oidc-provider'
import { autoSubmit } from './http.js'
import type { IdentityProviderOptions } from './options.js'
import { isPublicHost } from './public-host.js'
import type { ResourceServer } from './resources.js'

/**
 * panva's `features`: what spec/identity-provider.md turns on. @types/oidc-provider lags the library (dPoP wants a
 * nonceSecret, introspection refuses `true`), so the block is checked by panva at startup instead of by the compiler.
 */
export function features(
  options: IdentityProviderOptions,
  { defaultResource, resourceServer, certificate }: {
    defaultResource: string
    resourceServer: ResourceServer
    certificate: (ctx: KoaContextWithOIDC) => X509Certificate | undefined
  },
) {
  return {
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
  } as never
}
