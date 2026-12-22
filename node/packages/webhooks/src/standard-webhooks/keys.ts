import { createHash } from 'node:crypto'
import type { SignatureKey } from '@leonardopottmayer/tars-signatures'

/**
 * Standard Webhooks keys. To sign: `whsec_` secrets (`v1`) and `whsk_` private keys (`v2a`); to verify: `whsec_`
 * secrets and `whpk_` public keys. Several keys sign or are trusted at once, for rotation.
 */
export interface StandardWebhookKeys {
  keys: string[]
  /** The endpoint's id, which `v2a` signs; never sent. Required with `whsk_` and `whpk_` keys. */
  endpointId?: string
}

// DER prefixes that wrap a raw 32-byte Ed25519 seed into PKCS#8 and a raw public key into SubjectPublicKeyInfo.
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const pem = (label: string, prefix: Buffer, raw: Buffer) =>
  `-----BEGIN ${label}-----\n${Buffer.concat([prefix, raw]).toString('base64')}\n-----END ${label}-----`

export function parseKey(key: string): { version: 'v1' | 'v2a'; key: SignatureKey } {
  const i = key.indexOf('_')
  const prefix = i > 0 ? key.slice(0, i + 1) : ''
  const material = i > 0 ? key.slice(i + 1) : key
  const bytes = /^[A-Za-z0-9+/]*={0,2}$/.test(material) ? Buffer.from(material, 'base64') : Buffer.alloc(0)

  if (prefix === 'whsec_' && bytes.length >= 24 && bytes.length <= 64)
    return { version: 'v1', key: { id: key, algorithm: 'hmac-sha256', secret: bytes } }

  if (prefix === 'whsk_' && bytes.length === 32)
    return { version: 'v2a', key: { id: key, algorithm: 'ed25519', privateKeyPem: pem('PRIVATE KEY', PKCS8_PREFIX, bytes) } }

  if (prefix === 'whpk_' && bytes.length === 32)
    return { version: 'v2a', key: { id: key, algorithm: 'ed25519', publicKeyPem: pem('PUBLIC KEY', SPKI_PREFIX, bytes) } }

  throw new Error('A Standard Webhooks key is whsec_ (24 to 64 bytes), whsk_ or whpk_ (32 bytes), in base64.')
}

/** What a signature covers: `{id}.{timestamp}.{body}`, or with `v2a` `{endpointId}.{id}.{timestamp}.{body}`. */
export const content = (id: string, timestamp: number, body: Uint8Array, endpointId?: string) =>
  Buffer.concat([Buffer.from(endpointId === undefined ? `${id}.${timestamp}.` : `${endpointId}.${id}.${timestamp}.`), body])

export const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest()
