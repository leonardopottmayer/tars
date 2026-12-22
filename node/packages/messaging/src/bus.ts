import { randomUUID } from 'node:crypto'
import { currentContext } from '@leonardopottmayer/tars-context'
import { eventDelivery } from './delivery.js'
import type { BusOptions, EventBus, Subscription } from './event-bus.js'
import { routingKey } from './events.js'
import type { EventEnvelope } from './envelope.js'
import { tarsFormat } from './formats/tars.js'
import { tenants } from './tenants.js'
import type { Binding } from './transport.js'

/**
 * The bus: publishes events in the configured format, with the current correlation id and tenant, and runs each
 * handler inside the event's context and as its tenant, retrying with backoff and dead-lettering what still fails.
 */
export function createBus(options: BusOptions): EventBus {
  const { transport, source, format = tarsFormat } = options
  const subscriptions: Subscription[] = []
  let started = false
  const deliver = eventDelivery(options, subscriptions)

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
