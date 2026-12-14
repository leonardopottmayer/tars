import { currentContext, runWithContext } from '@leonardopottmayer/tars-context'
import { currentTenant, runWithTenant } from '@leonardopottmayer/tars-multitenancy'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { cloudEventsFormat, createBus, defineEvent, type EventEnvelope, memoryTransport, type Transport } from '../src/index.js'

const OrderPlaced = defineEvent({ name: 'orders.order-placed', schema: z.object({ orderId: z.string(), total: z.string() }) })
const Interaction = defineEvent<{ text: string }>({ name: 'inbound.interaction', version: 2, keyed: true })

const setup = (options: { retries?: number } = {}) => {
  const transport = memoryTransport()
  const bus = createBus({ transport, source: 'shop/orders', retries: options.retries ?? 0, retryDelayMs: 1 })
  return { transport, bus }
}

describe('bus', () => {
  it('delivers a payload with its envelope, in the publisher correlation id context', async () => {
    const { bus } = setup()
    const seen: { data: unknown; event: EventEnvelope; correlationId?: string }[] = []
    bus.subscribe(OrderPlaced, (data, event) => void seen.push({ data, event, correlationId: currentContext()?.correlationId }))
    await bus.start()
    await runWithContext({ correlationId: 'req-9' }, () => bus.publish(OrderPlaced, { orderId: 'o-1', total: '149.90' }))
    expect(seen).toHaveLength(1)
    expect(seen[0]!.data).toEqual({ orderId: 'o-1', total: '149.90' })
    expect(seen[0]!.event).toMatchObject({ name: 'orders.order-placed', version: 1, source: 'shop/orders', correlationId: 'req-9', routingKey: 'orders.order-placed' })
    expect(seen[0]!.event.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(seen[0]!.correlationId).toBe('req-9')
  })

  it('publishes with the current tenant and runs handlers as the event tenant', async () => {
    const { bus } = setup()
    const seen: (string | undefined)[] = []
    bus.subscribe(OrderPlaced, (_d, event) => void seen.push(`${event.tenantKey}:${currentTenant()?.key}`))
    await bus.start()
    await runWithTenant('acme', () => bus.publish(OrderPlaced, { orderId: 'o-1', total: '1' }))
    await runWithTenant('acme', () => bus.publish(OrderPlaced, { orderId: 'o-2', total: '1' }, { tenantKey: 'globex' }))
    await bus.publish(OrderPlaced, { orderId: 'o-3', total: '1' })
    await runWithTenant('acme', () => bus.publish(OrderPlaced, { orderId: 'o-4', total: '1' }, { tenantKey: undefined }))
    expect(seen).toEqual(['acme:acme', 'globex:globex', 'undefined:undefined', 'acme:acme'])
  })

  it('routes keyed events by pattern, relative to the name', async () => {
    const { bus } = setup()
    const agenda: string[] = []
    const all: string[] = []
    bus.subscribe(Interaction, (_d, e) => void agenda.push(e.routingKey), { pattern: 'agenda.#' })
    bus.subscribe(Interaction, (_d, e) => void all.push(e.routingKey))
    await bus.start()
    await bus.publish(Interaction, { text: 'done' }, { key: 'agenda.task_done' })
    await bus.publish(Interaction, { text: 'hi' }, { key: 'chat.message' })
    expect(agenda).toEqual(['inbound.interaction.agenda.task_done'])
    expect(all).toEqual(['inbound.interaction.agenda.task_done', 'inbound.interaction.chat.message'])
  })

  it('refuses a keyed event without a key, and a key on a broadcast one', async () => {
    const { bus } = setup()
    await expect(bus.publish(Interaction, { text: 'x' })).rejects.toThrow(/keyed/)
    await expect(bus.publish(OrderPlaced, { orderId: 'o', total: '1' }, { key: 'x' })).rejects.toThrow(/broadcast/)
    expect(() => bus.subscribe(OrderPlaced, () => {}, { pattern: '#' })).toThrow(/broadcast/)
  })

  it('retries with backoff, then dead-letters', async () => {
    const { bus, transport } = setup({ retries: 2 })
    let calls = 0
    bus.subscribe(OrderPlaced, () => {
      calls++
      throw new Error('database down')
    })
    await bus.start()
    await bus.publish(OrderPlaced, { orderId: 'o-1', total: '1.00' })
    expect(calls).toBe(3)
    expect(transport.deadLetters).toHaveLength(1)
  })

  it('a retry that succeeds acknowledges', async () => {
    const { bus, transport } = setup({ retries: 3 })
    let calls = 0
    bus.subscribe(OrderPlaced, () => {
      if (++calls < 2) throw new Error('flaky')
    })
    await bus.start()
    await bus.publish(OrderPlaced, { orderId: 'o-1', total: '1.00' })
    expect(calls).toBe(2)
    expect(transport.deadLetters).toHaveLength(0)
  })

  it('validates the payload with the schema, dead-lettering an invalid one', async () => {
    const { bus, transport } = setup()
    let handled = false
    bus.subscribe(OrderPlaced, () => void (handled = true))
    await bus.start()
    await bus.publish(OrderPlaced, { orderId: 'o-1' } as never)
    expect(handled).toBe(false)
    expect(transport.deadLetters).toHaveLength(1)
  })

  it('reads every enabled format: a producer can switch to CloudEvents without a coordinated deploy', async () => {
    const { bus, transport } = setup()
    const CloudPlaced = defineEvent<{ orderId: string; total: string }>({ name: 'orders.order-placed', format: cloudEventsFormat })
    const seen: string[] = []
    bus.subscribe(OrderPlaced, (d) => void seen.push(d.orderId))
    await bus.start()
    await bus.publish(CloudPlaced, { orderId: 'o-ce', total: '1.00' })
    expect(seen).toEqual(['o-ce'])
    expect(transport.deadLetters).toHaveLength(0)
  })

  it('a broker without key filtering refuses keyed events at startup', async () => {
    const kafkaLike: Transport = { ...memoryTransport(), keyedRouting: false }
    const bus = createBus({ transport: kafkaLike, source: 'shop/orders' })
    bus.subscribe(Interaction, () => {})
    await expect(bus.start()).rejects.toThrow(/can't filter by routing key/)
    await expect(bus.publish(Interaction, { text: 'x' }, { key: 'a' })).rejects.toThrow(/keyed/)
  })
})

it('defineEvent refuses an invalid name or version', () => {
  expect(() => defineEvent({ name: 'Orders.Created' })).toThrow()
  expect(() => defineEvent({ name: 'orders.created', version: 0 })).toThrow()
})
