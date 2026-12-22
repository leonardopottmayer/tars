import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { EventFormat } from './envelope.js'

const SEGMENT = '[a-z0-9]+(?:-[a-z0-9]+)*'
const NAME = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})+$`)

/** Whether `name` is a valid event name (spec/events.md): two or more `.` segments of lowercase words joined by `-`. */
export const isEventName = (name: string): boolean => NAME.test(name)

/** An integration event: its name and version on the wire, and the type of its payload. */
export interface EventDefinition<T = unknown> {
  readonly name: string
  readonly version: number
  /** A keyed event says who it is for (a routing suffix); a broadcast one doesn't. */
  readonly keyed: boolean
  /** Validates the payload a consumer receives (any Standard Schema library). */
  readonly schema?: StandardSchemaV1<unknown, T>
  /** The wire format of this event, over the bus's default. */
  readonly format?: EventFormat
}

/**
 * Declares an event. The name is chosen by hand, never derived from code, so renaming code never moves the event.
 * `defineEvent<OrderPlaced>({ name: 'orders.order-placed' })`, or with a `schema` the payload type comes from it.
 */
export function defineEvent<T>(definition: {
  name: string
  version?: number
  keyed?: boolean
  schema?: StandardSchemaV1<unknown, T>
  format?: EventFormat
}): EventDefinition<T> {
  if (!isEventName(definition.name)) throw new Error(`"${definition.name}" is not a valid event name (spec/events.md).`)
  const version = definition.version ?? 1
  if (!Number.isInteger(version) || version < 1) throw new Error(`The version of ${definition.name} must be an integer from 1.`)
  return { ...definition, version, keyed: definition.keyed ?? false }
}

/**
 * The routing key an event is published with: its name, or `{name}.{suffix}` for a keyed event. The suffix is trimmed
 * of dots and can't be empty or hold a wildcard.
 */
export function routingKey(name: string, suffix: string | null | undefined): string {
  if (suffix === null || suffix === undefined) return name
  const trimmed = suffix.trim().replace(/^\.+|\.+$/g, '')
  if (!trimmed) throw new Error(`A keyed event (${name}) needs a routing suffix.`)
  if (/[*#\s]/.test(trimmed)) throw new Error(`A published routing key can't hold "*", "#" or spaces: "${suffix}".`)
  return `${name}.${trimmed}`
}

/** Whether `key` matches the AMQP topic `pattern`: `*` is exactly one segment, `#` zero or more. */
export function matchesTopic(pattern: string, key: string): boolean {
  const match = (p: string[], k: string[]): boolean => {
    if (p.length === 0) return k.length === 0
    const [head, ...rest] = p
    if (head === '#') return match(rest, k) || (k.length > 0 && match(p, k.slice(1)))
    return k.length > 0 && (head === '*' || head === k[0]) && match(rest, k.slice(1))
  }
  return match(pattern.split('.'), key.split('.'))
}
