import { createHash, randomBytes } from 'node:crypto'
import { TarsError } from '@leonardopottmayer/tars-core'
import {
  computeContentDigest,
  type HttpMessageSigner,
  type HttpMessageVerifier,
  type HttpSignatureMessage,
} from '@leonardopottmayer/tars-http-signatures'
import { type SignatureAlgorithmCatalog, type SignatureKey, type SignatureKeyResolver, signatureAlgorithmCatalog } from '@leonardopottmayer/tars-signatures'

/** The header names of spec/webhooks.md. */
export const WebhookHeaders = {
  Id: 'webhook-id',
  Timestamp: 'webhook-timestamp',
  Signature: 'webhook-signature',
  ContentDigest: 'content-digest',
  SignatureInput: 'signature-input',
  HttpSignature: 'signature',
} as const

/** The error codes of spec/webhooks.md; both answer 401. */
export const WebhookErrorCodes = {
  InvalidSignature: 'Tars.Webhooks.InvalidSignature',
  TimestampOutOfRange: 'Tars.Webhooks.TimestampOutOfRange',
} as const

const invalidSignature = () =>
  new TarsError('unauthorized', { code: WebhookErrorCodes.InvalidSignature, detail: 'The webhook signature is missing or not valid.' })
const timestampOutOfRange = () =>
  new TarsError('unauthorized', { code: WebhookErrorCodes.TimestampOutOfRange, detail: 'The webhook timestamp is outside the tolerance.' })

/** The default tolerance: 5 minutes either way. */
export const DEFAULT_TOLERANCE_MS = 5 * 60_000

/** A header field, name and value; the order is kept. */
export type HeaderField = [name: string, value: string]

/** One attempt to send a webhook: the bytes of the body are signed and sent as they are. */
export interface OutgoingWebhook {
  /** The message id (`webhook-id`): the event id, the same on every attempt. */
  id: string
  /** When this attempt is signed (`webhook-timestamp`). */
  timestamp: Date
  /** The endpoint's URL. */
  url: string
  body: Uint8Array
  /** Default `application/json`. */
  contentType?: string
}

/** A webhook as it arrived: the method, the full URL, the header fields in order and the raw body. */
export interface IncomingWebhook {
  method: string
  url: string
  headers: HeaderField[]
  body: Uint8Array
}

const header = (headers: HeaderField[], name: string) => {
  const values = headers.filter(([k]) => k.toLowerCase() === name).map(([, v]) => v)
  return values.length ? values.join(', ') : undefined
}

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

function parseKey(key: string): { version: 'v1' | 'v2a'; key: SignatureKey } {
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

const content = (id: string, timestamp: number, body: Uint8Array, endpointId?: string) =>
  Buffer.concat([Buffer.from(endpointId === undefined ? `${id}.${timestamp}.` : `${endpointId}.${id}.${timestamp}.`), body])

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest()

/** Signs a webhook as Standard Webhooks says (the default scheme of spec/webhooks.md). */
export interface StandardWebhookSigner {
  /** `webhook-id`, `webhook-timestamp` and `webhook-signature` with one signature per key. */
  sign(webhook: OutgoingWebhook, keys: StandardWebhookKeys): HeaderField[]
}

/** `v1` is HMAC-SHA256 of `{id}.{timestamp}.{body}`; `v2a` is Ed25519 of the SHA-256 of `{endpointId}.{id}.{timestamp}.{body}`. */
export function standardWebhookSigner(algorithms: SignatureAlgorithmCatalog = signatureAlgorithmCatalog()): StandardWebhookSigner {
  return {
    sign(webhook, { keys, endpointId }) {
      const timestamp = Math.floor(webhook.timestamp.getTime() / 1000)
      const signatures = keys.map((k) => {
        const { version, key } = parseKey(k)
        if (key.publicKeyPem) throw new Error("A whpk_ public key can't sign; sign with the whsk_ private key.")
        let signature: Uint8Array
        if (version === 'v1') signature = algorithms.get('hmac-sha256').sign(content(webhook.id, timestamp, webhook.body), key)
        else {
          if (endpointId === undefined) throw new Error('v2a signs the endpoint id; set endpointId.')
          signature = algorithms.get('ed25519').sign(sha256(content(webhook.id, timestamp, webhook.body, endpointId)), key)
        }
        return `${version},${Buffer.from(signature).toString('base64')}`
      })
      return [
        [WebhookHeaders.Id, webhook.id],
        [WebhookHeaders.Timestamp, String(timestamp)],
        [WebhookHeaders.Signature, signatures.join(' ')],
      ]
    },
  }
}

/** Verifies a Standard Webhooks signature, the timestamp tolerance included. */
export interface StandardWebhookVerifier {
  /** Returns when one signature verifies with a trusted key; otherwise throws a 401 `TarsError` with a webhook code. */
  verify(webhook: IncomingWebhook, trusted: StandardWebhookKeys): void
}

export interface StandardWebhookVerifierOptions {
  algorithms?: SignatureAlgorithmCatalog
  /** Default 5 minutes. */
  toleranceMs?: number
  /** The clock, in milliseconds. Default `Date.now`. */
  now?: () => number
}

export function standardWebhookVerifier({
  algorithms = signatureAlgorithmCatalog(),
  toleranceMs = DEFAULT_TOLERANCE_MS,
  now = Date.now,
}: StandardWebhookVerifierOptions = {}): StandardWebhookVerifier {
  return {
    verify(webhook, trusted) {
      const id = header(webhook.headers, WebhookHeaders.Id)
      const timestampText = header(webhook.headers, WebhookHeaders.Timestamp)
      const signatures = header(webhook.headers, WebhookHeaders.Signature)
      if (!id || signatures === undefined || !/^\d+$/.test(timestampText ?? '')) throw invalidSignature()
      const timestamp = Number(timestampText)
      if (Math.abs(Math.floor(now() / 1000) - timestamp) > Math.floor(toleranceMs / 1000)) throw timestampOutOfRange()

      const keys = trusted.keys.map(parseKey)
      for (const candidate of signatures.split(' ').filter(Boolean)) {
        const comma = candidate.indexOf(',')
        if (comma < 0) continue
        const version = candidate.slice(0, comma)
        const encoded = candidate.slice(comma + 1)
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) continue
        const signature = Buffer.from(encoded, 'base64')
        for (const { key } of keys.filter((k) => k.version === version)) {
          const verified =
            version === 'v1'
              ? algorithms.get('hmac-sha256').verify(content(id, timestamp, webhook.body), signature, key)
              : trusted.endpointId !== undefined &&
                algorithms.get('ed25519').verify(sha256(content(id, timestamp, webhook.body, trusted.endpointId)), signature, key)
          if (verified) return
        }
      }
      throw invalidSignature()
    },
  }
}

/**
 * The RFC 9421 webhook profile: the label, the covered components in order, the `tag` parameter and the content
 * digest algorithm. An application passes its own to change it.
 */
export interface HttpSignatureWebhookProfile {
  label: string
  components: string[]
  tag: string
  digestAlgorithm: string
}

/** The profile of spec/webhooks.md. */
export const defaultWebhookProfile: Readonly<HttpSignatureWebhookProfile> = Object.freeze({
  label: 'webhook',
  components: ['"@method"', '"@authority"', '"@path"', '"@query"', '"content-type"', '"content-digest"', '"webhook-id"'],
  tag: 'tars-webhook',
  digestAlgorithm: 'sha-256',
})

/** Signs a webhook with the RFC 9421 webhook profile. */
export interface HttpSignatureWebhookSigner {
  /** The headers to send besides `content-type`: `content-digest`, `webhook-id`, `webhook-timestamp`, `signature-input`, `signature`. */
  sign(webhook: OutgoingWebhook, key: SignatureKey): HeaderField[]
}

export function httpSignatureWebhookSigner(
  signer: HttpMessageSigner,
  profile: HttpSignatureWebhookProfile = defaultWebhookProfile,
): HttpSignatureWebhookSigner {
  return {
    sign(webhook, key) {
      const created = Math.floor(webhook.timestamp.getTime() / 1000)
      const headers: HeaderField[] = [
        [WebhookHeaders.ContentDigest, computeContentDigest(profile.digestAlgorithm, webhook.body)],
        [WebhookHeaders.Id, webhook.id],
        [WebhookHeaders.Timestamp, String(created)],
      ]
      const message: HttpSignatureMessage = {
        method: 'POST',
        targetUri: webhook.url,
        headers: [['content-type', webhook.contentType ?? 'application/json'], ...headers],
      }
      const signature = signer.sign(message, {
        label: profile.label,
        components: profile.components,
        parameters: [['created', created], ['keyid', key.id], ['alg', key.algorithm], ['tag', profile.tag]],
      }, key)
      headers.push([WebhookHeaders.SignatureInput, signature.signatureInput], [WebhookHeaders.HttpSignature, signature.signature])
      return headers
    },
  }
}

/** Verifies a webhook signed with the RFC 9421 webhook profile, against the keys the message verifier trusts. */
export interface HttpSignatureWebhookVerifier {
  /**
   * Resolves when the signature verifies and meets the profile; otherwise rejects with a 401 `TarsError`. `trusted`
   * are the sender's keys; undefined trusts the message verifier's.
   */
  verify(webhook: IncomingWebhook, trusted?: SignatureKeyResolver): Promise<void>
}

export interface HttpSignatureWebhookVerifierOptions {
  profile?: HttpSignatureWebhookProfile
  /** Default 5 minutes. */
  toleranceMs?: number
}

export function httpSignatureWebhookVerifier(
  verifier: HttpMessageVerifier,
  { profile = defaultWebhookProfile, toleranceMs = DEFAULT_TOLERANCE_MS }: HttpSignatureWebhookVerifierOptions = {},
): HttpSignatureWebhookVerifier {
  return {
    async verify(webhook, trusted) {
      const { outcome } = await verifier.verify(
        { method: webhook.method, targetUri: webhook.url, headers: webhook.headers },
        webhook.body,
        { label: profile.label, requiredComponents: profile.components, toleranceMs, ...(trusted && { keys: trusted }) },
      )
      if (outcome === 'out-of-time') throw timestampOutOfRange()
      if (outcome !== 'valid') throw invalidSignature()
    },
  }
}

/** The `SecretProtector` context of an endpoint's secret: `tars.webhooks.{endpointId}`. */
export const protectionContext = (endpointId: string): string => `tars.webhooks.${endpointId}`

/** A new Standard Webhooks `v1` secret: `whsec_` and 32 random bytes in base64. */
export const newStandardSecret = (): string => `whsec_${randomBytes(32).toString('base64')}`

export * from './delivery.js'
export * from './receiving.js'
