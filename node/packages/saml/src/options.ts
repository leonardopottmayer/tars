import type { identityProvider, IdentityProviderOptions } from '@leonardopottmayer/tars-identity-provider-oidc-provider'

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
