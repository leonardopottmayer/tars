import type { WebhookDeliveryStore, WebhookPayloadSerializer, WebhookPublisher } from '@leonardopottmayer/tars-webhooks'
import type { WebhookRepository } from './models.js'

export interface SqlWebhookOptions {
  /** Default `tars_webhook_endpoint`; with its schema when it has one. */
  endpointTable?: string
  /** Default `tars_webhook_message`. */
  messageTable?: string
  /** Default spec/webhooks.md's payload. */
  serializer?: WebhookPayloadSerializer
  now?: () => number
}

export interface SqlWebhooks {
  repository: WebhookRepository
  /** Records messages in the open transaction of the database's unit of work; throws outside one. */
  publisher: WebhookPublisher
  /** For `webhookDispatcher`. */
  deliveryStore: WebhookDeliveryStore
}
