import type Provider from 'oidc-provider'
import { verifyClientSecret } from './client-secrets.js'

/** Where panva's provider differs from spec/identity-provider.md in ways its configuration can't change. */
export function adjustProvider(provider: Provider) {
  // spec/identity-provider.md takes a private-use scheme from any client, as Tars for .NET does; panva only from a native
  // one. A client with one is native, whatever it said or left out, so it registers, and reads back from the store
  // (which keeps no application_type), alike. The check runs on every client panva validates.
  type ClientSchema = { application_type: string; redirect_uris: string[]; redirectUris(): void }
  const Schema = (provider.Client as unknown as { Schema: { prototype: ClientSchema } }).Schema.prototype
  const checkRedirectUris = Schema.redirectUris

  Schema.redirectUris = function (this: typeof Schema) {
    if (this.redirect_uris.some((uri) => !/^https?:/i.test(uri))) this.application_type = 'native'
    checkRedirectUris.call(this)
  }

  // An access token always goes with the ID token, so its claims are at UserInfo (served below, not by panva). panva's
  // conformIdTokenClaims keeps them in the ID token when the access token has an audience, and every one here has.
  const IdToken = provider.IdToken.prototype as unknown as { scope: string; issue(options: { use: string }): Promise<string> }
  const issue = IdToken.issue

  IdToken.issue = function (this: typeof IdToken, issueOptions) {
    if (issueOptions.use === 'idtoken') this.scope = 'openid'
    return issue.call(this, issueOptions)
  }

  // Secrets are kept as hashes (above), so the comparison hashes what the client sent.
  ;(provider.Client.prototype as { compareClientSecret(actual: string): boolean }).compareClientSecret = function (this: { clientSecret?: string }, actual: string) {
    return verifyClientSecret(actual, this.clientSecret)
  }
}
