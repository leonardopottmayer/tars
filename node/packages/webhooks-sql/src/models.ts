import type { WebhookScheme } from '@leonardopottmayer/tars-webhooks'

/** An endpoint other systems registered: where webhooks go, which event types, and how they are signed. */
export interface WebhookEndpoint {
  id: string
  /** Whose endpoint this is (a tenant, a user); undefined when the application has one set. */
  owner?: string
  url: string
  scheme: WebhookScheme
  /** The event types it receives; empty receives every type. */
  eventTypes: string[]
  /** The signing secret, protected with `protectionContext(id)`. */
  protectedSecret: string
  /** RFC 9421 only. */
  keyId?: string
  /** RFC 9421 only. */
  algorithm?: string
  createdAt: Date
  /** When it was disabled (410 Gone, 5 days failing, or by hand); undefined while enabled. */
  disabledAt?: Date
  /** When its current run of failures began. */
  failingSince?: Date
}

export type WebhookMessageStatus = 'pending' | 'delivered' | 'failed'

/** One event to one endpoint, and how its delivery went. */
export interface WebhookMessage {
  id: string
  endpointId: string
  webhookId: string
  eventType: string
  status: WebhookMessageStatus
  attempts: number
  createdAt: Date
  nextAttemptAt?: Date
  deliveredAt?: Date
  lastStatusCode?: number
  lastError?: string
}

/** The endpoints and messages, for the application's screens and its API. */
export interface WebhookRepository {
  addEndpoint(endpoint: WebhookEndpoint): Promise<void>
  findEndpoint(id: string): Promise<WebhookEndpoint | undefined>
  /** The endpoints of `owner` (those without an owner when undefined). */
  listEndpoints(owner?: string): Promise<WebhookEndpoint[]>
  /** Saves every field but `id` and `createdAt`: url, types, secret, disabling and enabling. */
  updateEndpoint(endpoint: WebhookEndpoint): Promise<void>
  /** Removes the endpoint and its messages. */
  removeEndpoint(id: string): Promise<void>
  /** The endpoint's latest messages, newest first. */
  listMessages(endpointId: string, limit?: number): Promise<WebhookMessage[]>
  /** Sends a message again by hand: same `webhook-id`, pending now, attempts from zero. */
  resend(messageId: string): Promise<void>
}
