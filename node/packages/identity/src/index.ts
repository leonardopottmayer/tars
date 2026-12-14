import { createHash, createPrivateKey, createPublicKey, type KeyObject, randomBytes } from 'node:crypto'
import { InvalidTokenError, type Authenticator } from '@leonardopottmayer/tars-user-context'
import { exportJWK, type JWK, SignJWT } from 'jose'

export * from './endpoints.js'
export * from './stores.js'

/** Who signed in, as a sign-in flow resolves it; the issuer turns it into an access token. */
export interface AuthenticationResult {
  /** `sub`: the user id. */
  subject: string
  /** The application's own claims (`tenant_key`, `scope`, …). They can't replace the claims Tars sets. */
  claims?: Record<string, unknown>
  /** `sv`: the session version, when sign-out raises it to end every session (`revocationCheck`). */
  sessionVersion?: number
}

export interface IssuedToken {
  accessToken: string
  jti: string
  /** Seconds since the epoch. */
  expiresAt: number
}

export interface SigningKey {
  kid: string
  /** PEM (PKCS#8 or SEC1) of a P-256 key: the key that signs. Exactly one key has it. */
  privateKeyPem?: string
  /** PEM of a public key still published while the tokens it signed expire (rotation). */
  publicKeyPem?: string
}

export interface TokenIssuerOptions {
  /** `iss`; an absolute URL when other services discover the keys from it. */
  issuer: string
  /** `aud`: the services the tokens are for. */
  audience: string | string[]
  /** `client_id`. Default `tars`. */
  clientId?: string
  /** ES256 keys (default algorithm): one signs, the others are only published. */
  keys?: SigningKey[]
  /** HS256 instead, for one service that issues and verifies its own tokens: at least 32 bytes. No discovery. */
  secret?: string
  /** Access token lifetime, in seconds. Default 900 (15 minutes). */
  accessTokenLifetime?: number
}

export interface TokenIssuer {
  /** Signs an access token as spec/tokens.md says (`typ: at+jwt`, `client_id`, `jti`, `iat`, `nbf`, `exp`). */
  issue(result: AuthenticationResult): Promise<IssuedToken>
  /** The public keys, as a JWK Set. Empty with HS256. */
  jwks(): { keys: JWK[] }
  /** The OpenID Connect Discovery document: `issuer` and `jwks_uri`. */
  discovery(): { issuer: string; jwks_uri: string }
}

export const JWKS_PATH = '/.well-known/jwks.json'
export const DISCOVERY_PATH = '/.well-known/openid-configuration'

/** Issues access tokens. Checks its keys at once: a bad or missing key fails here, not on the first sign-in. */
export async function tokenIssuer(options: TokenIssuerOptions): Promise<TokenIssuer> {
  const { issuer, audience, clientId = 'tars', keys = [], secret, accessTokenLifetime = 900 } = options
  if (!(accessTokenLifetime > 0)) throw new TypeError('accessTokenLifetime must be positive.')
  let signing: { kid?: string; alg: string; key: KeyObject | Uint8Array }
  const published: JWK[] = []

  if (secret !== undefined) {
    const bytes = new TextEncoder().encode(secret)
    if (bytes.length < 32) throw new TypeError('The HS256 secret must be at least 32 bytes in UTF-8.')
    signing = { alg: 'HS256', key: bytes }
  } else {
    let signer: typeof signing | undefined
    for (const k of keys) {
      if (!k.kid) throw new TypeError('Every signing key needs a kid.')
      if (published.some((p) => p.kid === k.kid)) throw new TypeError(`The kid '${k.kid}' appears twice.`)
      const pem = k.privateKeyPem ?? k.publicKeyPem
      if (!pem) throw new TypeError(`Key '${k.kid}' needs a privateKeyPem or a publicKeyPem.`)
      const key = k.privateKeyPem ? createPrivateKey(pem) : createPublicKey(pem)
      if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new TypeError(`Key '${k.kid}' is not a P-256 key; ES256 needs P-256.`)
      if (k.privateKeyPem) {
        if (signer) throw new TypeError('Only one key may have a privateKeyPem: the key that signs.')
        signer = { kid: k.kid, alg: 'ES256', key }
      }
      published.push({ ...(await exportJWK(key.type === 'public' ? key : createPublicKey(key))), kid: k.kid, use: 'sig', alg: 'ES256' })
    }
    if (!signer) throw new TypeError('One key needs a privateKeyPem (`openssl ecparam -name prime256v1 -genkey -noout`), or pass an HS256 secret.')
    signing = signer
  }

  return {
    async issue(result) {
      const now = Math.floor(Date.now() / 1000)
      const jti = randomBytes(16).toString('hex')
      const expiresAt = now + accessTokenLifetime
      const accessToken = await new SignJWT({
        ...result.claims,
        sub: result.subject,
        client_id: clientId,
        jti,
        ...(result.sessionVersion === undefined ? {} : { sv: result.sessionVersion }),
      })
        .setProtectedHeader({ alg: signing.alg, typ: 'at+jwt', ...(signing.kid ? { kid: signing.kid } : {}) })
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt(now)
        .setNotBefore(now)
        .setExpirationTime(expiresAt)
        .sign(signing.key)
      return { accessToken, jti, expiresAt }
    },
    jwks: () => ({ keys: published }),
    discovery() {
      if (secret !== undefined) throw new TypeError('Discovery needs ES256: whoever can verify an HS256 token could also issue one.')
      return { issuer, jwks_uri: issuer.replace(/\/$/, '') + JWKS_PATH }
    },
  }
}

// Opaque tokens: base64url random bytes; stores keep only an uppercase hex SHA-256, as .NET does.
const opaque = (bytes: number) => randomBytes(bytes).toString('base64url')
export const hashSecret = (secret: string) => createHash('sha256').update(secret, 'utf8').digest('hex').toUpperCase()

/** What a refresh token keeps besides its owner. */
export interface RefreshTokenPayload {
  subject: string
  claims: Record<string, unknown>
  metadata?: Record<string, unknown>
}

/** Where refresh tokens live: by id, with the hash of their secret. The application implements it over its database. */
export interface RefreshTokenStore {
  store(id: string, hash: string, payload: RefreshTokenPayload, expiresAt: Date): Promise<void>
  /** The payload when id and hash match and the token is live, removing it (rotation); otherwise `undefined`. */
  take(id: string, hash: string): Promise<RefreshTokenPayload | undefined>
  /** The payload when id and hash match and the token is live, keeping it. */
  get(id: string, hash: string): Promise<RefreshTokenPayload | undefined>
  revoke(id: string): Promise<void>
  revokeAll(subject: string): Promise<void>
  /** The owner of a token already used (rotated away), so its reuse can end every session of that owner. */
  subjectOfUsed(id: string): Promise<string | undefined>
}

export interface RefreshTokensOptions {
  store: RefreshTokenStore
  /** In seconds. Default 7 days. */
  lifetime?: number
  /** Each use gives a new token and spends the old one. Default true. */
  rotation?: boolean
  /** Using a spent token revokes all of its owner's tokens (a sign it was stolen). Default true. */
  reuseDetection?: boolean
}

export interface RefreshTokens {
  issue(subject: string, claims?: Record<string, unknown>, metadata?: Record<string, unknown>): Promise<{ token: string; expiresAt: Date }>
  /** The payload, and whether to issue a new refresh token (rotation); `undefined` for a token that is not valid. */
  consume(token: string): Promise<{ payload: RefreshTokenPayload; rotate: boolean } | undefined>
  revoke(token: string): Promise<void>
}

/** Refresh tokens as `{id}:{secret}`, with rotation and reuse detection: the same format and hashes as .NET. */
export function refreshTokens(options: RefreshTokensOptions): RefreshTokens {
  const { store, lifetime = 7 * 86_400, rotation = true, reuseDetection = true } = options
  const split = (token: string) => {
    const colon = token.indexOf(':')
    return colon > 0 && colon < token.length - 1 ? { id: token.slice(0, colon), hash: hashSecret(token.slice(colon + 1)) } : undefined
  }
  return {
    async issue(subject, claims = {}, metadata) {
      const id = opaque(16)
      const secret = opaque(32)
      const expiresAt = new Date(Date.now() + lifetime * 1000)
      await store.store(id, hashSecret(secret), { subject, claims, ...(metadata ? { metadata } : {}) }, expiresAt)
      return { token: `${id}:${secret}`, expiresAt }
    },
    async consume(token) {
      const parts = split(token)
      if (!parts) return undefined
      if (!rotation) {
        const payload = await store.get(parts.id, parts.hash)
        return payload && { payload, rotate: false }
      }
      const payload = await store.take(parts.id, parts.hash)
      if (payload) return { payload, rotate: true }
      if (reuseDetection) {
        const owner = await store.subjectOfUsed(parts.id)
        if (owner) await store.revokeAll(owner)
      }
      return undefined
    },
    async revoke(token) {
      const colon = token.indexOf(':')
      if (colon > 0) await store.revoke(token.slice(0, colon))
    },
  }
}

/** Revoked access tokens and session versions. The application implements it, or uses the memory one. */
export interface RevocationStore {
  /** Revokes a token until it would have expired anyway. */
  revokeJti(jti: string, expiresAt: Date): Promise<void>
  isJtiRevoked(jti: string): Promise<boolean>
  sessionVersion(subject: string): Promise<number>
  /** Raises the session version: every token issued with an older `sv` stops working. */
  incrementSessionVersion(subject: string): Promise<number>
}

/**
 * Wraps an authenticator (`bearer`) so it also refuses a revoked `jti` and an `sv` older than the subject's session
 * version. For the service that issues the tokens; other services rely on the access token's short lifetime.
 */
export const revocationCheck =
  (authenticate: Authenticator, store: RevocationStore): Authenticator =>
  async (header) => {
    const user = await authenticate(header)
    if (!user) return user
    const { jti, sv } = user.claims
    if (typeof jti === 'string' && (await store.isJtiRevoked(jti))) throw new InvalidTokenError('The token was revoked.')
    if (typeof sv === 'number' && sv < (await store.sessionVersion(user.id))) throw new InvalidTokenError('The session was ended.')
    return user
  }

/** Single-use magic link tokens, by hash. */
export interface MagicLinkStore {
  store(hash: string, payload: Record<string, unknown>, expiresAt: Date): Promise<void>
  /** The payload when the token is live, removing it; otherwise `undefined`. */
  take(hash: string): Promise<Record<string, unknown> | undefined>
}

export interface MagicLinks {
  issue(payload: Record<string, unknown>): Promise<{ token: string; expiresAt: Date }>
  consume(token: string): Promise<Record<string, unknown> | undefined>
}

/** Magic link tokens: random, single use, kept only as a hash. `lifetime` in seconds, default 15 minutes. */
export function magicLinks(options: { store: MagicLinkStore; lifetime?: number }): MagicLinks {
  const { store, lifetime = 900 } = options
  return {
    async issue(payload) {
      const token = opaque(32)
      const expiresAt = new Date(Date.now() + lifetime * 1000)
      await store.store(hashSecret(token), payload, expiresAt)
      return { token, expiresAt }
    },
    consume: (token) => store.take(hashSecret(token)),
  }
}
