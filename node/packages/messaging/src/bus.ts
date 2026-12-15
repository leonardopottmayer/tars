import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { contextFromHeaders, CORRELATION_HEADER, currentContext, runWithContext } from '@leonardopottmayer/tars-context'
import { type EventDefinition, matchesTopic, routingKey } from './events.js'
import { cloudEventsFormat, type EventEnvelope, type EventFormat, tarsFormat } from './formats.js'

/** What a transport puts on the broker. */
export interface OutgoingMessage {
  /** The event id, unique per event: an outbox or a broker can deduplicate by it. */
  readonly eventId: string
  /** The event name: the exchange (RabbitMQ) or topic (Kafka). */
  readonly name: string
  readonly version: number
  /** When the event happened (ISO 8601). */
  readonly occurredAt: string
  readonly keyed: boolean
  readonly routingKey: string
  readonly contentType: string
  readonly body: string
}

/** What a service consumes: an event, and for a keyed one the pattern of the keys it wants (`#` when it wants all). */
export interface Binding {
  readonly name: string
  readonly keyed: boolean
  /** The full routing key pattern (`inbound.interaction.agenda.#`), or undefined for every message of the event. */
  readonly pattern?: string
}

/** A broker, seen from the bus. Deliveries that reject go to the broker's dead letters. */
export interface Transport {
  /** Whether the broker filters by routing key. One that doesn't (Kafka) refuses keyed events at startup. */
  readonly keyedRouting: boolean
  publish(message: OutgoingMessage): Promise<void>
  /** Starts consuming. `deliver` resolves to acknowledge; rejects when every retry failed, to dead-letter. */
  start(bindings: readonly Binding[], deliver: (message: { contentType: string; body: string }) => Promise<void>): Promise<void>
  close(): Promise<void>
}

// tars-multitenancy's current tenant, read and set by the shared symbol so this package needs no dependency on it.
const tenants = ((globalThis as Record<symbol, unknown>)[Symbol.for('tars.tenant')] ??= new AsyncLocalStorage()) as AsyncLocalStorage<{
  key: string
  code: string
  properties: Record<string, unknown>
}>

export type EventHandler<T> = (data: T, event: EventEnvelope<T>) => void | Promise<void>

export interface PublishOptions {
  /** The routing suffix of a keyed event: `agenda.task_done` makes `{name}.agenda.task_done`. */
  key?: string
  /** Default: the current tenant (tars-multitenancy). */
  tenantKey?: string
  headers?: Record<string, string>
}

export interface BusOptions {
  transport: Transport
  /** `{application}/{area}` of what this service publishes: `pandora/orders`. */
  source: string
  /** The format events are written in, unless an event says otherwise. Default: the Tars envelope. */
  format?: EventFormat
  /** The formats a consumer reads. Default: the Tars envelope and CloudEvents. */
  formats?: EventFormat[]
  /** Attempts after the first, before an event is dead-lettered. Default 3. */
  retries?: number
  /** The wait before the first retry, doubled on each one. Default 200 ms. */
  retryDelayMs?: number
  /** Called when a delivery fails for good, before it is dead-lettered. */
  onError?: (error: unknown, event: EventEnvelope | undefined) => void
}

interface Subscription {
  definition: EventDefinition<any>
  handler: EventHandler<any>
  pattern?: string
}

export interface EventBus {
  publish<T>(event: EventDefinition<T>, data: T, options?: PublishOptions): Promise<void>
  /**
   * Handles an event. `pattern`, for a keyed event, is relative to its name (`agenda.#`). Subscribe before `start`.
   */
  subscribe<T>(event: EventDefinition<T>, handler: EventHandler<T>, options?: { pattern?: string }): void
  start(): Promise<void>
  close(): Promise<void>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * The bus: publishes events in the configured format, with the current correlation id and tenant, and runs each
 * handler inside the event's context and as its tenant, retrying with backoff and dead-lettering what still fails.
 */
export function createBus(options: BusOptions): EventBus {
  const { transport, source, format = tarsFormat, formats = [tarsFormat, cloudEventsFormat], retries = 3, retryDelayMs = 200 } = options
  const readers = new Map(formats.map((f) => [f.contentType, f]))
  const subscriptions: Subscription[] = []
  let started = false

  async function handle(subscription: Subscription, event: EventEnvelope) {
    for (let attempt = 0; ; attempt++) {
      try {
        let data = event.data
        if (subscription.definition.schema) {
          const result = await subscription.definition.schema['~standard'].validate(data)
          if (result.issues) throw new Error(`Invalid ${event.name}: ${result.issues.map((i) => i.message).join('; ')}`)
          data = result.value
        }
        return await subscription.handler(data, { ...event, data })
      } catch (error) {
        if (attempt >= retries) throw error
        await sleep(retryDelayMs * 2 ** attempt)
      }
    }
  }

  async function deliver(message: { contentType: string; body: string }) {
    let event: EventEnvelope | undefined
    try {
      const reader = readers.get(message.contentType.split(';')[0]!.trim())
      if (!reader) throw new Error(`No format reads "${message.contentType}".`)
      event = reader.read(message.body)
      const context = contextFromHeaders((name) => (name === CORRELATION_HEADER ? event!.correlationId : undefined))
      const matching = subscriptions.filter(
        (s) => s.definition.name === event!.name && (!s.pattern || matchesTopic(s.pattern, event!.routingKey)),
      )
      const tenantKey = event.tenantKey
      const run = () => Promise.all(matching.map((s) => handle(s, event!)))
      await runWithContext(context, () =>
        tenantKey ? tenants.run({ key: tenantKey, code: tenantKey, properties: {} }, run) : tenants.exit(run),
      )
    } catch (error) {
      options.onError?.(error, event)
      throw error
    }
  }

  return {
    async publish(definition, data, publish = {}) {
      if (definition.keyed !== (publish.key !== undefined))
        throw new Error(definition.keyed ? `${definition.name} is keyed: publish it with a key.` : `${definition.name} is broadcast: it takes no key.`)
      if (definition.keyed && !transport.keyedRouting) throw new Error(`This broker can't route keyed events (${definition.name}).`)
      const event: EventEnvelope = {
        id: randomUUID(),
        name: definition.name,
        version: definition.version,
        occurredAt: new Date().toISOString(),
        source,
        correlationId: currentContext()?.correlationId,
        tenantKey: publish.tenantKey ?? tenants.getStore()?.key,
        routingKey: routingKey(definition.name, definition.keyed ? publish.key : null),
        headers: publish.headers ?? {},
        data,
      }
      const writer = definition.format ?? format
      await transport.publish({
        eventId: event.id,
        name: definition.name,
        version: definition.version,
        occurredAt: event.occurredAt,
        keyed: definition.keyed,
        routingKey: event.routingKey,
        contentType: writer.contentType,
        body: writer.write(event),
      })
    },

    subscribe(definition, handler, { pattern } = {}) {
      if (started) throw new Error('Subscribe before start().')
      if (pattern !== undefined && !definition.keyed) throw new Error(`${definition.name} is broadcast: it takes no pattern.`)
      subscriptions.push({ definition, handler, pattern: pattern === undefined ? undefined : `${definition.name}.${pattern.trim().replace(/^\.+|\.+$/g, '')}` })
    },

    async start() {
      started = true
      if (!transport.keyedRouting) {
        const keyed = subscriptions.find((s) => s.definition.keyed)
        if (keyed) throw new Error(`This broker can't filter by routing key: ${keyed.definition.name} is keyed (spec/events.md).`)
      }
      const bindings = new Map<string, Binding>()
      for (const { definition, pattern } of subscriptions) {
        const key = `${definition.name}|${pattern ?? ''}`
        bindings.set(key, { name: definition.name, keyed: definition.keyed, pattern })
      }
      await transport.start([...bindings.values()], deliver)
    },

    close: () => transport.close(),
  }
}

/**
 * A transport inside the process, for tests and for modules of one process: publishing delivers to the matching
 * subscriptions at once, and what fails for good lands in `deadLetters`.
 */
export function memoryTransport() {
  let bindings: readonly Binding[] = []
  let deliver: ((message: { contentType: string; body: string }) => Promise<void>) | undefined
  const deadLetters: OutgoingMessage[] = []
  return {
    keyedRouting: true,
    deadLetters,
    async publish(message: OutgoingMessage) {
      const wanted = bindings.some((b) => b.name === message.name && (!b.pattern || matchesTopic(b.pattern, message.routingKey)))
      if (!wanted || !deliver) return
      await deliver(message).catch(() => deadLetters.push(message))
    },
    async start(next: readonly Binding[], handler: typeof deliver) {
      bindings = next
      deliver = handler
    },
    async close() {
      deliver = undefined
    },
  } satisfies Transport & { deadLetters: OutgoingMessage[] }
}
