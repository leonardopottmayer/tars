import { hashSecret, opaque } from './secrets.js'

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
