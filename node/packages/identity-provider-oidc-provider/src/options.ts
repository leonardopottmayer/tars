import type { Authenticator } from '@leonardopottmayer/tars-user-context'
import type { ClientMetadata, Configuration } from 'oidc-provider'
import type { TarsAdapter } from './adapter.js'

export interface ConfiguredClient extends ClientMetadata {
  /** Skips the consent screen. Only a configured client can be first-party. */
  first_party?: boolean
}

export interface IdentityProviderOptions {
  /** `iss`: the provider's URL, with no path (the provider serves `/connect/...` and `/.well-known/...` at its root). */
  issuer: string
  /** The P-256 key that signs tokens (PKCS#8 or SEC1 PEM): the same key as the issuer of spec/tokens.md. */
  signingKey: { kid: string; privateKeyPem: string }
  /** Public keys published beside the signing key (rotation): the next key before it signs, the last one until its tokens expire. */
  publishedKeys?: { kid: string; publicKeyPem: string }[]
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
  adapter?: new (name: string) => TarsAdapter
  /** Grant types a dynamically registered client may ask for. Default `authorization_code`, `refresh_token`. */
  registrationGrantTypes?: string[]
  /** Requires `Authorization: Bearer <token>` on dynamic registration. Default: open. */
  registrationAccessToken?: string
  /** Lets a Client ID Metadata Document, or a client's jwks_uri, live on a private address (tests, a LAN). Default false. */
  allowPrivateMetadataHosts?: boolean
  /** Reads the client certificate from the `Client-Cert` header (RFC 9440): only behind a proxy that strips it. */
  trustClientCertHeader?: boolean
  /** Last word on panva's configuration (lifetimes, features), applied before the provider is built. */
  configure?: (configuration: Configuration) => void
}
