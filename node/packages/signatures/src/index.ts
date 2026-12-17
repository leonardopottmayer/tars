import { constants, createHmac, createPrivateKey, createPublicKey, type KeyObject, sign, timingSafeEqual, verify } from 'node:crypto'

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

/**
 * One signature algorithm. Tars ships `hmac-sha256`, `ecdsa-p256-sha256`, `rsa-pss-sha512` and `ed25519`; an
 * application adds another (the rest of the IANA registry, a post-quantum one) by writing its own.
 */
export interface SignatureAlgorithm {
  /** The algorithm's name in the IANA HTTP Signature Algorithms registry (spec/webhooks.md). */
  readonly name: string
  sign(data: Uint8Array, key: SignatureKey): Uint8Array
  verify(data: Uint8Array, signature: Uint8Array, key: SignatureKey): boolean
}

/** Finds a trusted key by its id. A key the resolver doesn't know is not trusted. */
export interface SignatureKeyResolver {
  find(keyId: string): Promise<SignatureKey | undefined>
}

const privateKey = (key: SignatureKey): KeyObject => {
  if (!key.privateKeyPem) throw new Error(`The key '${key.id}' has no private key.`)
  return createPrivateKey(key.privateKeyPem)
}

const publicKey = (key: SignatureKey): KeyObject => {
  const pem = key.publicKeyPem ?? key.privateKeyPem
  if (!pem) throw new Error(`The key '${key.id}' has no public key.`)
  return createPublicKey(pem)
}

/** Runs a verification, answering false instead of throwing on a malformed signature. */
const safely = (check: () => boolean): boolean => {
  try {
    return check()
  } catch {
    return false
  }
}

const hmac = (data: Uint8Array, key: SignatureKey): Uint8Array => {
  if (!key.secret) throw new Error(`The key '${key.id}' has no secret.`)
  return createHmac('sha256', key.secret).update(data).digest()
}

/** `hmac-sha256`: HMAC-SHA256 with the key's secret, compared in constant time. */
export const hmacSha256: SignatureAlgorithm = {
  name: 'hmac-sha256',
  sign: hmac,
  verify(data, signature, key) {
    const expected = hmac(data, key)
    return signature.length === expected.length && timingSafeEqual(expected, signature)
  },
}

const p256 = (k: KeyObject): KeyObject => {
  if (k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('ecdsa-p256-sha256 needs a P-256 key.')
  return k
}

/** `ecdsa-p256-sha256`: ECDSA on P-256 with SHA-256, the signature as `r ‖ s` (64 bytes), not DER. */
export const ecdsaP256Sha256: SignatureAlgorithm = {
  name: 'ecdsa-p256-sha256',
  sign: (data, key) => sign('sha256', data, { key: p256(privateKey(key)), dsaEncoding: 'ieee-p1363' }),
  verify: (data, signature, key) =>
    safely(() => verify('sha256', data, { key: p256(publicKey(key)), dsaEncoding: 'ieee-p1363' }, signature)),
}

const pss = { padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 64 }

/** `rsa-pss-sha512`: RSASSA-PSS with SHA-512, MGF1 SHA-512 and a 64-byte salt. */
export const rsaPssSha512: SignatureAlgorithm = {
  name: 'rsa-pss-sha512',
  sign: (data, key) => sign('sha512', data, { key: privateKey(key), ...pss }),
  verify: (data, signature, key) => safely(() => verify('sha512', data, { key: publicKey(key), ...pss }, signature)),
}

/** `ed25519`: Ed25519 (RFC 8032), no prehash. */
export const ed25519: SignatureAlgorithm = {
  name: 'ed25519',
  sign: (data, key) => sign(null, data, privateKey(key)),
  verify: (data, signature, key) => safely(() => verify(null, data, publicKey(key), signature)),
}

/** The four algorithms every Tars implementation signs and verifies. */
export const defaultSignatureAlgorithms: readonly SignatureAlgorithm[] = [hmacSha256, ecdsaP256Sha256, rsaPssSha512, ed25519]

/** The algorithms by name. */
export interface SignatureAlgorithmCatalog {
  /** The algorithm named `name`, or undefined when none is registered. */
  find(name: string): SignatureAlgorithm | undefined
  /** The algorithm named `name`; throws, naming the fix, when none is registered. */
  get(name: string): SignatureAlgorithm
}

/**
 * A catalog of `algorithms` (default: the four of the spec). When two share a name the first wins, so an application
 * puts its own before Tars': `signatureAlgorithmCatalog([mine, ...defaultSignatureAlgorithms])`.
 */
export function signatureAlgorithmCatalog(
  algorithms: readonly SignatureAlgorithm[] = defaultSignatureAlgorithms,
): SignatureAlgorithmCatalog {
  const byName = new Map<string, SignatureAlgorithm>()
  for (const a of algorithms) if (!byName.has(a.name)) byName.set(a.name, a)
  return {
    find: (name) => byName.get(name),
    get(name) {
      const a = byName.get(name)
      if (!a) throw new Error(`No signature algorithm '${name}' is registered. Add it to the catalog.`)
      return a
    },
  }
}

/** A resolver over a fixed list of keys, by id. */
export function inMemoryKeyResolver(keys: readonly SignatureKey[]): SignatureKeyResolver {
  const byId = new Map(keys.map((k) => [k.id, k]))
  return { find: async (keyId) => byId.get(keyId) }
}
