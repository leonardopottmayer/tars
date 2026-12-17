import type { SecretProtector } from '@leonardopottmayer/tars-data-protection'
import type { SignatureKey } from '@leonardopottmayer/tars-signatures'
import {
  type HttpSignatureWebhookSigner,
  protectionContext,
  type StandardWebhookSigner,
} from './index.js'

/** How an endpoint's webhooks are signed. */
export type WebhookScheme = 'standard-webhooks' | 'http-signatures'

/** A fact to send as a webhook to every endpoint that subscribes to its `type`. */
export interface WebhookEvent {
  /** The event id (a UUID): the `webhook-id` of every message it becomes. */
  id: string
  /** The event name, as spec/events.md names it (`orders.order-paid`). */
  type: string
  version: number
  /** When the fact happened: the payload's `timestamp`. */
  occurredAt: Date
  /** The payload's `data`. */
  data: unknown
}

/** Turns an event into the bytes of the request body, serialized once for every attempt to every endpoint. */
export type WebhookPayloadSerializer = (event: WebhookEvent) => Uint8Array

/** spec/webhooks.md's payload: `{ type, version, timestamp, data }`, the timestamp in UTC with `Z`. */
export const jsonWebhookPayload: WebhookPayloadSerializer = (event) =>
  new TextEncoder().encode(
    JSON.stringify({ type: event.type, version: event.version, timestamp: event.occurredAt.toISOString().replace('.000Z', 'Z'), data: event.data }),
  )

/** Records a webhook to every enabled endpoint that subscribes to the event, in the caller's transaction. */
export interface WebhookPublisher {
  /** One message per subscribed endpoint of `owner` (endpoints without an owner when undefined). */
  publish(event: WebhookEvent, owner?: string): Promise<void>
}

/** The endpoint of a delivery. */
export interface WebhookDeliveryEndpoint {
  /** `v2a` signs it, and the secret is protected with `tars.webhooks.{id}`. */
  id: string
  url: string
  scheme: WebhookScheme
  /**
   * The signing secret, protected. Standard Webhooks: the `whsec_`/`whsk_` keys separated by spaces. RFC 9421: a PEM
   * private key, or the base64 of an HMAC secret.
   */
  protectedSecret: string
  /** RFC 9421 only. */
  keyId?: string
  /** RFC 9421 only. */
  algorithm?: string
  /** Disabled after the message was recorded: the message then fails unsent. */
  disabled: boolean
  /** When the endpoint's current run of failures began; undefined while it delivers. */
  failingSince?: Date
}

/** A message the dispatcher claimed and will try to send now. */
export interface WebhookDelivery {
  messageId: string
  /** The `webhook-id`. */
  webhookId: string
  body: Uint8Array
  /** How many attempts already failed. */
  attempts: number
  endpoint: WebhookDeliveryEndpoint
}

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

/** What an answer means for the message. */
export type WebhookOutcome = 'delivered' | 'retry' | 'disable'

/** Decides what an answer means and when the next attempt goes. */
export interface WebhookRetryPolicy {
  /** The outcome of an answer with `status` (undefined: no answer). */
  classify(status: number | undefined): WebhookOutcome
  /** Milliseconds after the failure at `failedAt` until the next attempt, before jitter; undefined when `failedAttempt` was the last. */
  nextDelayMs(failedAttempt: number, retryAfter: string | undefined, failedAt: Date): number | undefined
}

/** Standard Webhooks' schedule: the delay before each attempt, in milliseconds. */
export const DEFAULT_SCHEDULE_MS: readonly number[] = [0, 5, 300, 1_800, 7_200, 18_000, 36_000, 50_400, 72_000, 86_400].map((s) => s * 1000)

/**
 * spec/webhooks.md's outcomes and schedule: 2xx is delivered, 410 disables the endpoint, anything else retries after
 * the next delay of `scheduleMs`, or later when `Retry-After` (seconds or an HTTP date) asks for it.
 */
export function standardRetryPolicy(scheduleMs: readonly number[] = DEFAULT_SCHEDULE_MS): WebhookRetryPolicy {
  return {
    classify: (status) => (status !== undefined && status >= 200 && status <= 299 ? 'delivered' : status === 410 ? 'disable' : 'retry'),
    nextDelayMs(failedAttempt, retryAfter, failedAt) {
      if (failedAttempt < 1 || failedAttempt >= scheduleMs.length) return undefined
      const delay = scheduleMs[failedAttempt]!
      let asked: number | undefined
      if (retryAfter && /^\d+$/.test(retryAfter.trim())) asked = Number(retryAfter.trim()) * 1000
      else if (retryAfter && /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retryAfter.trim())) {
        const date = Date.parse(retryAfter)
        if (!Number.isNaN(date) && new Date(date).toUTCString() === retryAfter.trim()) asked = date - failedAt.getTime()
      }
      return asked !== undefined && asked > delay ? asked : delay
    },
  }
}

/** The result of one attempt, to record. */
export interface WebhookDeliveryResult {
  messageId: string
  endpointId: string
  /** When the attempt ended. */
  at: Date
  delivered: boolean
  /** When to try again; undefined when delivered or failed for good. */
  nextAttemptAt?: Date
  disableEndpoint: boolean
  status?: number
  error?: string
}

/** Where the dispatcher claims due messages and records what happened to them. */
export interface WebhookDeliveryStore {
  /** Claims up to `batchSize` messages due at `now`, hidden from other dispatchers until `until`. */
  lease(now: Date, until: Date, batchSize: number): Promise<WebhookDelivery[]>
  /** Records a batch of results: the messages, and the endpoints' failing runs and disabling. */
  record(results: WebhookDeliveryResult[]): Promise<void>
  /**
   * Deletes up to `batchSize` messages delivered before `deliveredBefore`, oldest recorded first. Failed messages stay,
   * to be resent or inspected. Resolves to how many were deleted.
   */
  purge(deliveredBefore: Date, batchSize: number): Promise<number>
}

export interface WebhookDispatcherOptions {
  store: WebhookDeliveryStore
  sender: WebhookSender
  /** Default spec/webhooks.md's. */
  policy?: WebhookRetryPolicy
  /** Up to this fraction of the delay is added at random. Default 0.1. */
  maxJitter?: number
  /** An endpoint failing this long with nothing delivered is disabled. Default 5 days. */
  disableEndpointAfterMs?: number
  /** How often the dispatcher looks for due messages when the last pass found fewer than a batch. Default 5 s. */
  pollingIntervalMs?: number
  /** Messages claimed per pass. Default 50, as in .NET. */
  batchSize?: number
  /** How long a claimed message stays hidden from other dispatchers; above the timeout. Default 5 min. */
  leaseMs?: number
  /** How long delivered messages are kept, to inspect or resend; 0 keeps them for good. Default 7 days. */
  retentionMs?: number
  /** How often delivered messages are purged. Default 1 hour. */
  purgeIntervalMs?: number
  /** Messages deleted per purge pass. Default 500. */
  purgeBatchSize?: number
  /** Called when a send or a pass fails, and when an endpoint is disabled. */
  onError?: (error: unknown) => void
  now?: () => number
  random?: () => number
}

export interface WebhookDispatcher {
  /** One pass: claims the due messages, sends them at once and records each outcome. Resolves to how many it claimed. */
  dispatchOnce(): Promise<number>
  /** Deletes one batch of messages delivered more than `retentionMs` ago. Resolves to how many. */
  purgeOnce(): Promise<number>
  /** Polls until `stop`, and purges every `purgeIntervalMs`. */
  start(): void
  /** Stops polling and waits for the pass in flight. */
  stop(): Promise<void>
}

/**
 * Sends the due messages, outside any transaction: delivery is at-least-once, and a crash after the receiver
 * answered sends the message again with the same `webhook-id`. Any number of dispatchers can run.
 */
export function webhookDispatcher({
  store,
  sender,
  policy = standardRetryPolicy(),
  maxJitter = 0.1,
  disableEndpointAfterMs = 5 * 24 * 3_600_000,
  pollingIntervalMs = 5_000,
  batchSize = 50,
  leaseMs = 300_000,
  retentionMs = 7 * 24 * 3_600_000,
  purgeIntervalMs = 3_600_000,
  purgeBatchSize = 500,
  onError,
  now = Date.now,
  random = Math.random,
}: WebhookDispatcherOptions): WebhookDispatcher {
  async function attempt(delivery: WebhookDelivery): Promise<WebhookDeliveryResult> {
    const { messageId, endpoint } = delivery
    if (endpoint.disabled)
      return { messageId, endpointId: endpoint.id, at: new Date(now()), delivered: false, disableEndpoint: false, error: 'The endpoint is disabled.' }
    let result: WebhookAttemptResult
    try {
      result = await sender(delivery)
    } catch (error) {
      onError?.(error)
      result = { error: (error as Error).message }
    }
    const at = new Date(now())
    const outcome = policy.classify(result.status)
    const base = { messageId, endpointId: endpoint.id, at, ...(result.status !== undefined && { status: result.status }) }
    if (outcome === 'delivered') return { ...base, delivered: true, disableEndpoint: false }

    const disable = outcome === 'disable' || at.getTime() - (endpoint.failingSince ?? at).getTime() >= disableEndpointAfterMs
    const delay = disable ? undefined : policy.nextDelayMs(delivery.attempts + 1, result.retryAfter, at)
    if (disable) onError?.(new Error(`Webhook endpoint ${endpoint.id} is disabled: ${outcome === 'disable' ? 'it answered 410 Gone' : 'nothing was delivered to it for too long'}.`))
    return {
      ...base,
      delivered: false,
      disableEndpoint: disable,
      ...(delay !== undefined && { nextAttemptAt: new Date(at.getTime() + delay + delay * random() * maxJitter) }),
      ...(result.error && { error: result.error }),
    }
  }

  async function dispatchOnce() {
    const start = now()
    const leased = await store.lease(new Date(start), new Date(start + leaseMs), batchSize)
    if (leased.length === 0) return 0
    // ponytail: the whole batch at once, bounded by batchSize; a per-endpoint limit when one receiver can't take it.
    await store.record(await Promise.all(leased.map(attempt)))
    return leased.length
  }

  const purgeOnce = () => (retentionMs > 0 ? store.purge(new Date(now() - retentionMs), purgeBatchSize) : Promise.resolve(0))

  let timer: NodeJS.Timeout | undefined
  let running: Promise<unknown> = Promise.resolve()
  let stopped = true
  let nextPurge = 0
  async function pass() {
    let full = false
    try {
      full = (await dispatchOnce()) >= batchSize
      if (now() >= nextPurge) {
        while (!stopped && (await purgeOnce()) >= purgeBatchSize) {
          // a backlog: keep going
        }
        nextPurge = now() + purgeIntervalMs
      }
    } catch (error) {
      onError?.(error)
    }
    if (!stopped) timer = setTimeout(() => (running = pass()), full ? 0 : pollingIntervalMs)
  }

  return {
    dispatchOnce,
    purgeOnce,
    start() {
      if (!stopped) return
      stopped = false
      nextPurge = now() + purgeIntervalMs
      running = pass()
    },
    async stop() {
      stopped = true
      clearTimeout(timer)
      await running
    },
  }
}
