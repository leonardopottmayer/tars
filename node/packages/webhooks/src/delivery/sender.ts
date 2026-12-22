import type { SecretProtector } from '@leonardopottmayer/tars-data-protection'
import type { SignatureKey } from '@leonardopottmayer/tars-signatures'
import type { HttpSignatureWebhookSigner } from '../http-signature-webhooks/signer.js'
import { protectionContext } from '../secrets.js'
import type { StandardWebhookSigner } from '../standard-webhooks/signer.js'
import type { WebhookDelivery } from './store.js'

/** What the receiver did with one attempt. */
export interface WebhookAttemptResult {
  /** Undefined when no answer came (timeout, connection error). */
  status?: number
  /** The `Retry-After` header of a 429 or 503, as sent. */
  retryAfter?: string
  error?: string
}

/** Signs and posts one attempt. Never throws for the receiver's failures: they come back in the result. */
export type WebhookSender = (delivery: WebhookDelivery) => Promise<WebhookAttemptResult>

export interface HttpWebhookSenderOptions {
  /** Unprotects the endpoint's secret with `tars.webhooks.{endpointId}`. */
  protector: SecretProtector
  /** Needed when an endpoint uses Standard Webhooks. */
  standardSigner?: StandardWebhookSigner
  /** Needed when an endpoint uses RFC 9421. */
  httpSignatureSigner?: HttpSignatureWebhookSigner
  /** Default 15 seconds. */
  timeoutMs?: number
  /** Default the global `fetch`; pass another to add a proxy or a dispatcher. */
  fetch?: typeof fetch
  now?: () => number
}

/** Posts each attempt with `fetch` (no redirects, the timeout), signed now with the endpoint's scheme and secret. */
export function httpWebhookSender({
  protector,
  standardSigner,
  httpSignatureSigner,
  timeoutMs = 15_000,
  fetch: send = fetch,
  now = Date.now,
}: HttpWebhookSenderOptions): WebhookSender {
  return async ({ webhookId, body, endpoint }) => {
    const secret = protector.unprotect(endpoint.protectedSecret, protectionContext(endpoint.id))
    const webhook = { id: webhookId, timestamp: new Date(now()), url: endpoint.url, body }
    let headers

    if (endpoint.scheme === 'standard-webhooks') {
      if (!standardSigner) throw new Error('httpWebhookSender: an endpoint uses Standard Webhooks; pass a standardSigner.')
      headers = standardSigner.sign(webhook, { keys: secret.split(' ').filter(Boolean), endpointId: endpoint.id })
    } else {
      if (!httpSignatureSigner) throw new Error('httpWebhookSender: an endpoint uses RFC 9421; pass an httpSignatureSigner.')
      if (!endpoint.keyId || !endpoint.algorithm) throw new Error(`Endpoint ${endpoint.id} signs with RFC 9421 but has no key id or algorithm.`)

      const key: SignatureKey = secret.startsWith('-----BEGIN')
        ? { id: endpoint.keyId, algorithm: endpoint.algorithm, privateKeyPem: secret }
        : { id: endpoint.keyId, algorithm: endpoint.algorithm, secret: Buffer.from(secret, 'base64') }

      headers = httpSignatureSigner.sign(webhook, key)
    }

    try {
      const response = await send(endpoint.url, {
        method: 'POST',
        headers: [['content-type', 'application/json'], ...headers],
        body: Buffer.from(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      })

      await response.body?.cancel()
      const { status } = response
      const retryAfter = status === 429 || status === 503 ? (response.headers.get('retry-after') ?? undefined) : undefined

      return { status, ...(retryAfter && { retryAfter }), ...(!response.ok && { error: `The endpoint answered ${status}.` }) }
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError'
      return { error: timedOut ? 'The endpoint did not answer within the timeout.' : (error as Error).message }
    }
  }
}
