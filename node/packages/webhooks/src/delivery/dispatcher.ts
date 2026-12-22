import type { WebhookDispatcher, WebhookDispatcherOptions } from './dispatcher-options.js'
import { standardRetryPolicy } from './retry-policy.js'
import type { WebhookAttemptResult } from './sender.js'
import type { WebhookDelivery, WebhookDeliveryResult } from './store.js'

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
