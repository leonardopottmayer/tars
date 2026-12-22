import type { Cache } from '@leonardopottmayer/tars-caching'
import type { SignatureKeyResolver } from '@leonardopottmayer/tars-signatures'
import type { WebhookScheme } from './delivery/events.js'
import type { HttpSignatureWebhookVerifier } from './http-signature-webhooks/verifier.js'
import { type HeaderField, type IncomingWebhook, WebhookHeaders } from './models.js'
import type { StandardWebhookVerifier } from './standard-webhooks/verifier.js'

/** A system that sends webhooks to this application: how its webhooks are signed and the keys trusted for it. */
export interface WebhookSource {
  /** Default `standard-webhooks`. */
  scheme?: WebhookScheme
  /** Standard Webhooks: the `whsec_` secrets and `whpk_` public keys trusted, several during a rotation. */
  keys?: string[]
  /** Standard Webhooks `v2a`: the endpoint id the sender signs. */
  endpointId?: string
  /** RFC 9421: the keys trusted for this source only; undefined trusts the message verifier's. */
  httpSignatureKeys?: SignatureKeyResolver
}

/** The `webhook-id`s already processed, per source, so a redelivery isn't processed twice. */
export interface WebhookDuplicateStore {
  /** Claims the id; false when it was already claimed (processed, or being processed). */
  claim(source: string, webhookId: string): Promise<boolean>
  /** Gives the claim up, so the sender's retry is processed. */
  release(source: string, webhookId: string): Promise<void>
}

/**
 * Processed ids in the Tars cache (Redis when several instances receive) under `tars:webhooks:{source}:{id}`, kept
 * `retentionMs`: default 4 days, past the last retry of the Standard Webhooks schedule, since each retry is signed anew.
 */
export function cacheDuplicateStore(cache: Cache, { retentionMs = 4 * 24 * 3_600_000 }: { retentionMs?: number } = {}): WebhookDuplicateStore {
  const key = (source: string, id: string) => `tars:webhooks:${source}:${id}`
  return {
    claim: (source, id) => cache.setIfAbsent(key(source, id), 1, { ttlMs: retentionMs }),
    release: (source, id) => cache.delete(key(source, id)),
  }
}

export interface WebhookReceiverOptions {
  /** The sources by name, as the routes name them. */
  sources: Record<string, WebhookSource>
  duplicates: WebhookDuplicateStore
  /** Needed when a source uses Standard Webhooks. */
  standardVerifier?: StandardWebhookVerifier
  /** Needed when a source uses RFC 9421; its message verifier holds the keys of the sources without their own. */
  httpSignatureVerifier?: HttpSignatureWebhookVerifier
}

/** Whether to run the endpoint: not for a duplicate (answer 204); otherwise run it and say whether it succeeded. */
export type WebhookDecision = { action: 'duplicate' } | { action: 'run'; finish(succeeded: boolean): Promise<void> }

export interface WebhookReceiver {
  /**
   * Verifies `webhook` with the source's scheme and claims its id. Throws a 401 `TarsError` when it doesn't verify.
   * Call `finish(false)` when the endpoint throws or answers other than 2xx: the claim is given up for the retry.
   */
  begin(source: string, webhook: IncomingWebhook): Promise<WebhookDecision>
}

/** The engine every adapter uses. Checks the sources when it is created, so a misconfiguration stops the start. */
export function webhookReceiver({ sources, duplicates, standardVerifier, httpSignatureVerifier }: WebhookReceiverOptions): WebhookReceiver {
  for (const [name, s] of Object.entries(sources)) {
    if ((s.scheme ?? 'standard-webhooks') === 'standard-webhooks') {
      if (!s.keys?.length) throw new Error(`Webhook source '${name}': Standard Webhooks needs keys.`)
      if (s.keys.some((k) => k.startsWith('whpk_')) && !s.endpointId) throw new Error(`Webhook source '${name}': whpk_ keys need the endpointId.`)
      if (!standardVerifier) throw new Error(`Webhook source '${name}' uses Standard Webhooks; pass a standardVerifier.`)
    } else if (!httpSignatureVerifier) throw new Error(`Webhook source '${name}' uses RFC 9421; pass an httpSignatureVerifier.`)
  }
  return {
    async begin(name, webhook) {
      const source = sources[name]
      if (!source) throw new Error(`No webhook source '${name}' is configured.`)

      if ((source.scheme ?? 'standard-webhooks') === 'standard-webhooks')
        standardVerifier!.verify(webhook, { keys: source.keys!, ...(source.endpointId && { endpointId: source.endpointId }) })
      else await httpSignatureVerifier!.verify(webhook, source.httpSignatureKeys)

      // Both schemes sign the webhook-id, so it is there once the signature verified.
      const id = webhook.headers.find(([k]) => k.toLowerCase() === WebhookHeaders.Id)![1]
      if (!(await duplicates.claim(name, id))) return { action: 'duplicate' }

      return { action: 'run', finish: (succeeded) => (succeeded ? Promise.resolve() : duplicates.release(name, id)) }
    },
  }
}

/** `[name, value, name, value...]`, as Node's `rawHeaders`, into header fields. */
export const headerFields = (raw: readonly string[]): HeaderField[] =>
  Array.from({ length: raw.length / 2 }, (_, i) => [raw[2 * i]!, raw[2 * i + 1]!] as HeaderField)
