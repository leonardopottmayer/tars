import type { SqlDatabase } from '@leonardopottmayer/tars-data-sql'
import { jsonWebhookPayload } from '@leonardopottmayer/tars-webhooks'
import { sqlWebhookDeliveryStore } from './delivery-store.js'
import type { SqlWebhookOptions, SqlWebhooks } from './options.js'
import { sqlWebhookPublisher } from './publisher.js'
import { sqlWebhookRepository } from './repository.js'
import { webhookTables } from './tables.js'

/** The webhook tables (the `sql/webhooks.*.sql` scripts create them), with the names Tars for .NET uses. */
export function sqlWebhooks<Tx>(
  database: SqlDatabase<Tx>,
  { endpointTable = 'tars_webhook_endpoint', messageTable = 'tars_webhook_message', serializer = jsonWebhookPayload, now = Date.now }: SqlWebhookOptions = {},
): SqlWebhooks {
  const tables = webhookTables(database, endpointTable, messageTable)
  const repository = sqlWebhookRepository(tables, now)
  const publisher = sqlWebhookPublisher(tables, serializer, now)
  const deliveryStore = sqlWebhookDeliveryStore(tables)

  return { repository, publisher, deliveryStore }
}
