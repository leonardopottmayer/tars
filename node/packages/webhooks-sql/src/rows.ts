import type { WebhookScheme } from '@leonardopottmayer/tars-webhooks'
import type { WebhookEndpoint, WebhookMessage, WebhookMessageStatus } from './models.js'

export const ENDPOINT_COLUMNS = 'id, owner, url, scheme, event_types, protected_secret, key_id, algorithm, created_at, disabled_at, failing_since'
export const MESSAGE_COLUMNS = 'id, endpoint_id, webhook_id, event_type, status, attempts, created_at, next_attempt_at, delivered_at, last_status_code, last_error'

const date = (v: unknown) => (v == null ? undefined : new Date(v as string | Date))

export function toEndpoint(raw: Record<string, unknown>): WebhookEndpoint {
  const r = lowerKeys(raw)
  const types = String(r.event_types ?? '').split(' ').filter(Boolean)

  return {
    id: String(r.id).toLowerCase(),
    ...(r.owner != null && { owner: String(r.owner) }),
    url: String(r.url),
    scheme: String(r.scheme) as WebhookScheme,
    eventTypes: types,
    protectedSecret: String(r.protected_secret),
    ...(r.key_id != null && { keyId: String(r.key_id) }),
    ...(r.algorithm != null && { algorithm: String(r.algorithm) }),
    createdAt: date(r.created_at)!,
    ...(r.disabled_at != null && { disabledAt: date(r.disabled_at) }),
    ...(r.failing_since != null && { failingSince: date(r.failing_since) }),
  }
}

export function toMessage(raw: Record<string, unknown>): WebhookMessage {
  const r = lowerKeys(raw)
  return {
    id: String(r.id).toLowerCase(),
    endpointId: String(r.endpoint_id).toLowerCase(),
    webhookId: String(r.webhook_id).toLowerCase(),
    eventType: String(r.event_type),
    status: String(r.status) as WebhookMessageStatus,
    attempts: Number(r.attempts),
    createdAt: date(r.created_at)!,
    ...(r.next_attempt_at != null && { nextAttemptAt: date(r.next_attempt_at) }),
    ...(r.delivered_at != null && { deliveredAt: date(r.delivered_at) }),
    ...(r.last_status_code != null && { lastStatusCode: Number(r.last_status_code) }),
    ...(r.last_error != null && { lastError: String(r.last_error) }),
  }
}

// Oracle answers column names in upper case.
export function lowerKeys(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v])) as Record<string, unknown>
}
