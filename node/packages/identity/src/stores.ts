import type { MagicLinkStore } from './magic-links.js'
import type { RefreshTokenPayload, RefreshTokenStore } from './refresh-tokens.js'
import type { RevocationStore } from './revocation.js'

// In-process stores, for one instance, tests and development: tokens are lost on restart.
// ponytail: expired entries are dropped when read, never swept; a long-running process with many abandoned tokens
// should use a store over its database.

export function memoryRefreshTokenStore(now: () => number = Date.now): RefreshTokenStore {
  const live = new Map<string, { hash: string; payload: RefreshTokenPayload; expiresAt: number }>()
  const used = new Map<string, string>()
  const find = (id: string, hash: string) => {
    const entry = live.get(id)
    if (!entry || entry.hash !== hash) return undefined
    if (entry.expiresAt <= now()) return void live.delete(id)
    return entry
  }

  return {
    async store(id, hash, payload, expiresAt) {
      live.set(id, { hash, payload, expiresAt: expiresAt.getTime() })
    },
    async take(id, hash) {
      const entry = find(id, hash)
      if (!entry) return undefined
      live.delete(id)
      used.set(id, entry.payload.subject)
      return entry.payload
    },
    get: async (id, hash) => find(id, hash)?.payload,
    async revoke(id) {
      live.delete(id)
    },
    async revokeAll(subject) {
      for (const [id, entry] of live) if (entry.payload.subject === subject) live.delete(id)
    },
    subjectOfUsed: async (id) => used.get(id),
  }
}

export function memoryRevocationStore(now: () => number = Date.now): RevocationStore {
  const revoked = new Map<string, number>()
  const versions = new Map<string, number>()

  return {
    async revokeJti(jti, expiresAt) {
      revoked.set(jti, expiresAt.getTime())
    },
    async isJtiRevoked(jti) {
      const until = revoked.get(jti)
      if (until === undefined) return false
      if (until > now()) return true
      revoked.delete(jti)
      return false
    },
    sessionVersion: async (subject) => versions.get(subject) ?? 0,
    async incrementSessionVersion(subject) {
      const next = (versions.get(subject) ?? 0) + 1
      versions.set(subject, next)
      return next
    },
  }
}

export function memoryMagicLinkStore(now: () => number = Date.now): MagicLinkStore {
  const tokens = new Map<string, { payload: Record<string, unknown>; expiresAt: number }>()
  return {
    async store(hash, payload, expiresAt) {
      tokens.set(hash, { payload, expiresAt: expiresAt.getTime() })
    },
    async take(hash) {
      const entry = tokens.get(hash)
      tokens.delete(hash)
      return entry && entry.expiresAt > now() ? entry.payload : undefined
    },
  }
}
