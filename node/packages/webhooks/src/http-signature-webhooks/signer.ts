import { computeContentDigest, type HttpMessageSigner, type HttpSignatureMessage } from '@leonardopottmayer/tars-http-signatures'
import type { SignatureKey } from '@leonardopottmayer/tars-signatures'
import { type HeaderField, type OutgoingWebhook, WebhookHeaders } from '../models.js'
import { defaultWebhookProfile, type HttpSignatureWebhookProfile } from './profile.js'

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
