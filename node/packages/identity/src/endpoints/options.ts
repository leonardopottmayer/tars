import type { AuthenticationResult } from '../authentication.js'
import type { MagicLinks } from '../magic-links.js'
import type { RefreshTokens } from '../refresh-tokens.js'
import type { RevocationStore } from '../revocation.js'
import type { TokenIssuer } from '../token-issuer.js'

export type Resolve<A extends unknown[]> = (...args: A) => Promise<AuthenticationResult | undefined>

/** How tokens reach the client (the same modes as .NET's `TokenDeliveryMode`). */
export interface DeliveryOptions {
  /**
   * `header` (default): `Authorization` and `X-Refresh-Token` response headers. `cookie`: HttpOnly cookies. `body`:
   * `{ access_token, refresh_token, expires_at, token_type }`. `hybrid`: cookies for a browser, headers for the rest,
   * told by `X-Client-Type` (`web` or `api`) or by how the request itself came authenticated.
   */
  mode?: 'header' | 'cookie' | 'body' | 'hybrid'
  accessCookie?: string
  refreshCookie?: string
  cookiePath?: string
  /** The refresh cookie's path, to send it only to the refresh endpoint. Default `cookiePath`. */
  refreshCookiePath?: string
  sameSite?: 'Strict' | 'Lax' | 'None'
  /** Default true. */
  secure?: boolean
  refreshHeader?: string
  clientTypeHeader?: string
}

export interface IdentityEndpointsOptions {
  issuer: TokenIssuer
  /** Without it, sign-ins give no refresh token and there is no refresh endpoint. */
  refresh?: RefreshTokens
  /** `POST {base}/sign-in/password` with `{ username, password }`: the application checks the password. */
  password?: Resolve<[{ username: string; password: string }]>
  /** `POST {base}/sign-in/api-key` with the key in `X-Api-Key` (`apiKeyHeader`). */
  apiKey?: Resolve<[string]>
  apiKeyHeader?: string
  /** `POST {base}/sign-in/magic-link/request` with `{ target, returnUrl? }`, then `.../consume` with `{ token }`. */
  magicLink?: {
    links: MagicLinks
    /** Sends `url` (the link) to `target`, by email or any other channel. */
    send(target: string, url: string, expiresAt: Date): Promise<void>
    /** The user the consumed payload (`{ target, returnUrl? }`) belongs to. */
    resolve: Resolve<[Record<string, unknown>]>
    /** Where the link points; the token goes in the `tokenParameter` query parameter (default `token`). */
    baseUrl: string
    tokenParameter?: string
  }
  /** On refresh: the user again (a role changed, an account locked); `undefined` refuses. Default: same subject and claims. */
  onRefresh?: Resolve<[string, Record<string, unknown>]>
  /** On sign-out, before tokens are revoked. */
  onSignOut?: (subject: string) => Promise<void>
  /** Sign-out revokes the access token's `jti` (and with `sessionVersion`, every session of the user). */
  revocation?: { store: RevocationStore; sessionVersion?: boolean }
  delivery?: DeliveryOptions
  /** Default `/identity`. */
  basePath?: string
  /** Absolute origins a `returnUrl` may point to, besides local paths. */
  allowedReturnUrlOrigins?: string[]
  /** Serve discovery and the JWKS at the issuer URL's path. Default true with ES256. */
  discovery?: boolean
}

export interface IdentityEndpoints {
  /** Answers a request to one of its routes; `undefined` for any other request. */
  handle(request: Request): Promise<Response | undefined>
  /** The routes it answers, for frameworks that register routes one by one (Fastify). */
  routes: readonly { method: 'GET' | 'POST'; path: string }[]
}
