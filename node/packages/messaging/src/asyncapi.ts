import type { StandardJSONSchemaV1 } from '@standard-schema/spec'
import type { EventDefinition } from './events.js'
import { cloudEventsFormat } from './formats/cloud-events.js'
import type { EventFormat } from './envelope.js'
import { tarsFormat } from './formats/tars.js'

type Schema = Record<string, unknown>

export interface AsyncApiOptions {
  info: { title: string; version: string; description?: string }
  /** The events this service publishes. */
  publishes?: readonly EventDefinition[]
  /** The events this service consumes. */
  consumes?: readonly EventDefinition[]
  /** The bus's default format; an event's own `format` wins. Default: the Tars envelope. */
  format?: EventFormat
}

const str = { type: 'string' }
const headers = { type: 'object', additionalProperties: str }

// The envelope each shipped format writes (spec/events.md, "Wire formats"), around the event's payload.
function envelope(format: EventFormat, event: EventDefinition, data: Schema): Schema {
  if (format.contentType === cloudEventsFormat.contentType)
    return {
      type: 'object',
      required: ['specversion', 'id', 'type', 'source', 'time', 'eventversion', 'data'],
      properties: {
        specversion: { const: '1.0' },
        id: { ...str, format: 'uuid' },
        type: { const: event.name },
        source: str,
        time: { ...str, format: 'date-time' },
        datacontenttype: { const: 'application/json' },
        eventversion: { const: event.version },
        correlationid: str,
        tenantkey: str,
        routingkey: str,
        data,
      },
    }

  if (format.contentType !== tarsFormat.contentType) return data

  return {
    type: 'object',
    required: ['id', 'name', 'version', 'occurredAt', 'data'],
    properties: {
      id: { ...str, format: 'uuid' },
      name: { const: event.name },
      version: { const: event.version },
      occurredAt: { ...str, format: 'date-time' },
      source: str,
      correlationId: str,
      tenantKey: str,
      routingKey: str,
      headers,
      data,
    },
  }
}

// The payload's JSON Schema, when the event's schema library exposes one (Standard JSON Schema: Zod 4.2+, ArkType...).
const payload = (event: EventDefinition): Schema =>
  (event.schema as Partial<StandardJSONSchemaV1> | undefined)?.['~standard']?.jsonSchema?.input({ target: 'draft-07' }) ?? {}

/**
 * The AsyncAPI 3.0 document of a service's events: a channel per event (keyed events take the routing suffix as the
 * `{suffix}` parameter), its message as the wire format writes it, with the payload's JSON Schema when the event's
 * schema library exposes one, and a `send` or `receive` operation per event published or consumed. Serve it as JSON
 * or YAML next to the OpenAPI document.
 */
export function asyncApi(options: AsyncApiOptions): Schema {
  const channels: Record<string, Schema> = {}
  const operations: Record<string, Schema> = {}
  const add = (events: readonly EventDefinition[] | undefined, action: 'send' | 'receive') => {
    for (const event of events ?? []) {
      const id = event.name
      const format = event.format ?? options.format ?? tarsFormat

      channels[id] ??= {
        address: event.keyed ? `${event.name}.{suffix}` : event.name,
        ...(event.keyed ? { parameters: { suffix: { description: 'Who the event is for: the routing key suffix.' } } } : {}),
        messages: {
          [id]: { name: event.name, title: `${event.name} v${event.version}`, contentType: format.contentType, payload: envelope(format, event, payload(event)) },
        },
      }

      operations[`${action}.${id}`] = { action, channel: { $ref: `#/channels/${id}` } }
    }
  }

  add(options.publishes, 'send')
  add(options.consumes, 'receive')

  return { asyncapi: '3.0.0', info: options.info, defaultContentType: 'application/json', channels, operations }
}
