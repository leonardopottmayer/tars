import { createHash, timingSafeEqual } from 'node:crypto'
import type { TarsAdapter } from './adapter.js'

/** How a client secret is stored: the same as Tars for .NET's `ClientSecretHashes`, so both read one client table. */
export const hashClientSecret = (secret: string) => `sha256:${createHash('sha256').update(secret, 'utf8').digest('hex')}`

/** Whether `secret` is the one `hash` was made from, in constant time. */
export function verifyClientSecret(secret: string, hash: string | undefined) {
  const [actual, expected] = [Buffer.from(hashClientSecret(secret)), Buffer.from(hash ?? '')]
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

// A registered client's secret is stored as its hash; a generated secret is base64url, so never looks like one.
export function hashingClientSecrets(Base: new (name: string) => TarsAdapter) {
  return class extends Base {
    constructor(name: string) {
      super(name)
      if (name !== 'Client') return
      const upsert = this.upsert.bind(this)
      this.upsert = (id, payload, expiresIn) =>
        upsert(id, typeof payload.client_secret === 'string' && !payload.client_secret.startsWith('sha256:') ? { ...payload, client_secret: hashClientSecret(payload.client_secret) } : payload, expiresIn)
    }
  }
}
