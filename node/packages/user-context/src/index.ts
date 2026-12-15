import { AsyncLocalStorage } from 'node:async_hooks'
import { PROBLEM_CONTENT_TYPE, problemForStatus, unauthorized } from '@leonardopottmayer/tars-core'
import { createRemoteJWKSet, errors, type JWTPayload, jwtVerify } from 'jose'

/** The user a request acts for, from the access token's claims (spec/tokens.md). */
export interface TarsUser<C extends object = Record<string, unknown>> {
  /** `sub`: the key for permissions. */
  readonly id: string
  /** `client_id`: the client the token was issued to. */
  readonly clientId: string
  /** `tenant_key`, in multitenant applications. */
  readonly tenantKey?: string
  /** `scope`, split. */
  readonly scopes: readonly string[]
  /** Every claim, the application's own included. */
  readonly claims: JWTPayload & C
}

/** Builds the user from claims already verified: a token's payload, or what another library verified. */
export function userFromClaims<C extends object = Record<string, unknown>>(claims: JWTPayload & C): TarsUser<C> {
  const { sub, client_id, tenant_key, scope } = claims as JWTPayload & Record<string, unknown>
  return {
    id: String(sub),
    clientId: String(client_id),
    ...(typeof tenant_key === 'string' ? { tenantKey: tenant_key } : {}),
    scopes: typeof scope === 'string' ? scope.split(' ').filter(Boolean) : [],
    claims,
  }
}

// On globalThis, so copies of this package in different bundles (Next.js) share it.
const storage = ((globalThis as Record<symbol, unknown>)[Symbol.for('tars.user')] ??= new AsyncLocalStorage<TarsUser>()) as AsyncLocalStorage<TarsUser>

/** Runs `fn` with `user` as the current user. */
export const runWithUser = <T>(user: TarsUser | undefined, fn: () => T): T => (user ? storage.run(user, fn) : fn())

/** The user of the running request, or `undefined` when it is anonymous (or outside a request). */
export const currentUser = <C extends object = Record<string, unknown>>(): TarsUser<C> | undefined => storage.getStore() as TarsUser<C> | undefined

/** The user of the running request; throws a 401 `Tars.Unauthorized` when it is anonymous. */
export function requireUser<C extends object = Record<string, unknown>>(): TarsUser<C> {
  const user = currentUser<C>()
  if (!user) throw unauthorized()
  return user
}

/** Thrown by an authenticator for a token it refuses; the adapters answer it with a 401 (RFC 6750 `invalid_token`). */
export class InvalidTokenError extends Error {
  override name = 'InvalidTokenError'
}

/**
 * Finds the user of a request from its headers: `undefined` for an anonymous request, `InvalidTokenError` for a token
 * it refuses. `bearer()` is the default; write one to take claims another library verified (with `userFromClaims`).
 */
export type Authenticator = (header: (name: string) => string | null | undefined) => Promise<TarsUser | undefined>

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

/** A cookie's value from a `Cookie` header. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return undefined
}

/** The 401 answer to a refused token: Problem Details with `WWW-Authenticate: Bearer error="invalid_token"`. */
export const invalidTokenAnswer = (path: string | undefined) => ({
  status: 401,
  headers: { 'content-type': PROBLEM_CONTENT_TYPE, 'www-authenticate': 'Bearer error="invalid_token"' },
  body: JSON.stringify(problemForStatus(401, { instance: path })),
})
