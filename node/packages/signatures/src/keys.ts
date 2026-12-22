import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'

/**
 * A key a signature is made or checked with. An HMAC key has a `secret`; an asymmetric key has a PEM private key to
 * sign and a PEM public key to verify (either is enough for that side).
 */
export interface SignatureKey {
  /** The key id: `keyid` in RFC 9421. */
  id: string
  /** The algorithm the key is for, by its IANA name (`ed25519`, `hmac-sha256`...). */
  algorithm: string
  /** The shared secret of a symmetric algorithm. */
  secret?: Uint8Array
  /** The private key as PEM (PKCS#8, or the algorithm's own format such as SEC1 for ECDSA). */
  privateKeyPem?: string
  /** The public key as PEM (SubjectPublicKeyInfo). */
  publicKeyPem?: string
}

/** Finds a trusted key by its id. A key the resolver doesn't know is not trusted. */
export interface SignatureKeyResolver {
  find(keyId: string): Promise<SignatureKey | undefined>
}

/** A resolver over a fixed list of keys, by id. */
export function inMemoryKeyResolver(keys: readonly SignatureKey[]): SignatureKeyResolver {
  const byId = new Map(keys.map((k) => [k.id, k]))
  return { find: async (keyId) => byId.get(keyId) }
}

/** The key's private half; throws when it has none. */
export const privateKey = (key: SignatureKey): KeyObject => {
  if (!key.privateKeyPem) throw new Error(`The key '${key.id}' has no private key.`)
  return createPrivateKey(key.privateKeyPem)
}

/** The key's public half, from the public PEM or the private one; throws when it has neither. */
export const publicKey = (key: SignatureKey): KeyObject => {
  const pem = key.publicKeyPem ?? key.privateKeyPem
  if (!pem) throw new Error(`The key '${key.id}' has no public key.`)
  return createPublicKey(pem)
}
