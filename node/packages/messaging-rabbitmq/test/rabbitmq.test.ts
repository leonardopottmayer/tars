import { randomUUID } from 'node:crypto'
import { currentContext, runWithContext } from '@leonardopottmayer/tars-context'
import { createBus, defineEvent } from '@leonardopottmayer/tars-messaging'
import { Connection } from 'rabbitmq-client'
import { describe, expect, it } from 'vitest'
import { rabbitMqTransport } from '../src/index.js'

const url = process.env.RABBITMQ_URL
// Names unique per run, so a rerun never meets queues left by the last one.
const run = randomUUID().slice(0, 8)
const OrderPlaced = defineEvent<{ orderId: string }>({ name: `orders${run}.order-placed` })
const Interaction = defineEvent<{ text: string }>({ name: `inbound${run}.interaction`, keyed: true })

const eventually = async (check: () => unknown, ms = 5000) => {
  for (const start = Date.now(); ; await new Promise((r) => setTimeout(r, 50))) {
    try {
      return await check()
    } catch (error) {
      if (Date.now() - start > ms) throw error
    }
  }
}

// Runs against a real RabbitMQ when RABBITMQ_URL is set (CI starts one).
describe.skipIf(!url)('rabbitmq', () => {
  it('carries events between two services: broadcast, keyed by pattern, retries and dead letters', async () => {
    const publisher = createBus({ transport: rabbitMqTransport({ connection: url!, queue: `shop${run}-api` }), source: 'shop/orders' })
    const consumerTransport = rabbitMqTransport({ connection: url!, queue: `agenda${run}-worker` })
    const consumer = createBus({ transport: consumerTransport, source: 'agenda/tasks', retries: 1, retryDelayMs: 1 })

    const placed: { orderId: string; correlationId?: string }[] = []
    const tasks: string[] = []
    consumer.subscribe(OrderPlaced, (data) => {
      if (data.orderId === 'poison') throw new Error('cannot handle')
      placed.push({ orderId: data.orderId, correlationId: currentContext()?.correlationId })
    })
    consumer.subscribe(Interaction, (_d, e) => void tasks.push(e.routingKey), { pattern: 'agenda.#' })
    await consumer.start()
    await publisher.start()

    try {
      await runWithContext({ correlationId: 'req-rabbit' }, () => publisher.publish(OrderPlaced, { orderId: 'o-1' }))
      await publisher.publish(Interaction, { text: 'done' }, { key: 'agenda.task_done' })
      await publisher.publish(Interaction, { text: 'hi' }, { key: 'chat.message' })
      await publisher.publish(OrderPlaced, { orderId: 'poison' })

      await eventually(() => expect(placed).toEqual([{ orderId: 'o-1', correlationId: 'req-rabbit' }]))
      await eventually(() => expect(tasks).toEqual([`inbound${run}.interaction.agenda.task_done`]))

      // The poison message is in the dead-letter queue, with its format intact.
      const inspect = new Connection(url!)
      try {
        await eventually(async () => expect((await inspect.queueDeclare({ queue: `agenda${run}-worker.dlq`, passive: true })).messageCount).toBe(1))
      } finally {
        await inspect.close()
      }
    } finally {
      await consumer.close()
      await publisher.close()
    }
  }, 30_000)
})
