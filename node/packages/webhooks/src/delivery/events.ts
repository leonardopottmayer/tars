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
