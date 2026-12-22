import type { WebhookRetryPolicy } from './retry-policy.js'
import type { WebhookSender } from './sender.js'
import type { WebhookDeliveryStore } from './store.js'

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
