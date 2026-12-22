import { contextFromHeaders, CORRELATION_HEADER, runWithContext } from '@leonardopottmayer/tars-context'
import type { BusOptions, Subscription } from './event-bus.js'
import { matchesTopic } from './events.js'
import { cloudEventsFormat } from './formats/cloud-events.js'
import type { EventEnvelope } from './envelope.js'
import { tarsFormat } from './formats/tars.js'
import { tenants } from './tenants.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * What the bus does with a message the transport delivers: reads it with the format its content type names, and runs
 * the matching handlers inside the event's context and as its tenant, retrying with backoff. Rejects when one still
 * fails, so the transport dead-letters the message.
 */
export function eventDelivery(options: BusOptions, subscriptions: readonly Subscription[]) {
  const { formats = [tarsFormat, cloudEventsFormat], retries = 3, retryDelayMs = 200 } = options
  const readers = new Map(formats.map((f) => [f.contentType, f]))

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

  return deliver
}
