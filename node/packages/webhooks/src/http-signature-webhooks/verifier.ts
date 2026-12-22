import type { HttpMessageVerifier } from '@leonardopottmayer/tars-http-signatures'
import type { SignatureKeyResolver } from '@leonardopottmayer/tars-signatures'
import { invalidSignature, timestampOutOfRange } from '../errors.js'
import { DEFAULT_TOLERANCE_MS, type IncomingWebhook } from '../models.js'
import { defaultWebhookProfile, type HttpSignatureWebhookProfile } from './profile.js'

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
