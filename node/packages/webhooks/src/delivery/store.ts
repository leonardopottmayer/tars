import type { WebhookScheme } from './events.js'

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
