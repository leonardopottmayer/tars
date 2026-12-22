import { type SignatureAlgorithmCatalog, signatureAlgorithmCatalog } from '@leonardopottmayer/tars-signatures'
import { type HeaderField, type OutgoingWebhook, WebhookHeaders } from '../models.js'
import { content, parseKey, sha256, type StandardWebhookKeys } from './keys.js'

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
