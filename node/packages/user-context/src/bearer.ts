import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import { type Authenticator, InvalidTokenError } from './authenticator.js'
import { readCookie } from './cookies.js'
import { userFromClaims } from './user.js'

export interface BearerOptions {
  /** The issuer URL: the token's `iss`, and where discovery starts (`{issuer}/.well-known/openid-configuration`). */
  issuer: string
  /** This service's audience; a token for another audience is refused. */
  audience: string | string[]
  /** Accepted algorithms. Default `ES256`, or `HS256` with `secret`. `none` is always refused. */
  algorithms?: string[]
  /**
   * A shared secret (HS256), for an application with a single service that issues and verifies its own tokens. With
   * it there is no discovery.
   */
  secret?: string | Uint8Array
  /** Allowed clock skew, in seconds. Default 60. */
  clockTolerance?: number
  /** The discovery path. Default `/.well-known/openid-configuration`. */
  discoveryPath?: string
  /**
   * A cookie that carries the token when there is no `Authorization` header (tars-identity's cookie delivery writes
   * `tars.at`). Default none: only the header.
   */
  cookie?: string
}

/**
 * Verifies `Authorization: Bearer <token>` as spec/tokens.md says: signature with a key from the issuer's JWKS (found
 * through discovery, cached, refetched once for an unknown `kid`), `typ: at+jwt`, `iss`, `aud`, `nbf`, `exp` and the
 * required claims.
 */
export function bearer(options: BearerOptions): Authenticator {
  const { issuer, audience, secret, clockTolerance = 60, discoveryPath = '/.well-known/openid-configuration', cookie } = options
  const algorithms = options.algorithms ?? [secret ? 'HS256' : 'ES256']
  let jwks: ReturnType<typeof createRemoteJWKSet> | undefined
  const discover = async () => {
    const response = await fetch(issuer.replace(/\/$/, '') + discoveryPath)
    if (!response.ok) throw new Error(`Discovery at ${issuer} answered ${response.status}.`)
    const { jwks_uri } = (await response.json()) as { jwks_uri?: string }
    if (!jwks_uri) throw new Error(`Discovery at ${issuer} has no jwks_uri.`)
    return createRemoteJWKSet(new URL(jwks_uri))
  }

  const key = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret

  return async (header) => {
    const authorization = header('authorization')
    const token = authorization ? /^Bearer +(\S+)$/i.exec(authorization.trim())?.[1] : cookie && readCookie(header('cookie'), cookie)
    if (authorization && !token) throw new InvalidTokenError('The Authorization header is not a Bearer token.')
    if (!token) return undefined

    const verifyOptions = {
      issuer,
      audience,
      algorithms,
      clockTolerance,
      typ: 'at+jwt',
      requiredClaims: ['sub', 'client_id', 'jti', 'iat', 'exp'],
    }

    try {
      const { payload } = key ? await jwtVerify(token, key, verifyOptions) : await jwtVerify(token, (jwks ??= await discover()), verifyOptions)
      return userFromClaims(payload)
    } catch (error) {
      // A token problem is a 401; an issuer that can't be reached is the server's problem (500).
      if (error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout)) throw new InvalidTokenError(error.message, { cause: error })
      throw error
    }
  }
}
