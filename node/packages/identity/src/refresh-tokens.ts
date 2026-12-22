import { hashSecret, opaque } from './secrets.js'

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
