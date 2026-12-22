import { type SignatureAlgorithmCatalog, signatureAlgorithmCatalog } from '@leonardopottmayer/tars-signatures'
import { invalidSignature, timestampOutOfRange } from '../errors.js'
import { DEFAULT_TOLERANCE_MS, header, type IncomingWebhook, WebhookHeaders } from '../models.js'
import { content, parseKey, sha256, type StandardWebhookKeys } from './keys.js'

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
