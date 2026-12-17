import { randomUUID } from 'node:crypto'
import { KafkaJS } from '@confluentinc/kafka-javascript'
import { currentContext, runWithContext } from '@leonardopottmayer/tars-context'
import { createBus, defineEvent } from '@leonardopottmayer/tars-messaging'
import { describe, expect, it } from 'vitest'
import { kafkaCheck, kafkaTransport } from '../src/index.js'

const brokers = process.env.KAFKA_BROKERS?.split(',')
// Names unique per run, so a rerun never meets topics or offsets left by the last one.
const run = randomUUID().slice(0, 8)
const OrderPlaced = defineEvent<{ orderId: string }>({ name: `orders${run}.order-placed` })
const Interaction = defineEvent<{ text: string }>({ name: `inbound${run}.interaction`, keyed: true })

const eventually = async (check: () => unknown, ms = 15_000) => {
  for (const start = Date.now(); ; await new Promise((r) => setTimeout(r, 100))) {
    try {
      return await check()
    } catch (error) {
      if (Date.now() - start > ms) throw error
    }
  }
}

// Runs against a real Kafka when KAFKA_BROKERS is set (CI starts one).
describe.skipIf(!brokers)('kafka', () => {
  it('answers the readiness check while the brokers are reachable', async () => {
    const transport = kafkaTransport({ brokers: brokers!, group: `health${run}` })
    try {
      await expect(kafkaCheck(transport)()).resolves.toBeUndefined()
      await expect(kafkaCheck(transport)()).resolves.toBeUndefined()
    } finally {
      await transport.close()
    }
  })

  it('fails the readiness check without a broker', async () => {
    // Closing would wait for a connection that never comes; the client is left to the end of the run.
    const transport = kafkaTransport({ brokers: ['localhost:1'], group: `health${run}`, config: { logLevel: KafkaJS.logLevel.NOTHING } })
    await expect(kafkaCheck(transport)()).rejects.toThrow(/No answer from Kafka/)
  }, 15_000)

  it('carries broadcast events between two services, with retries and a dead-letter topic', async () => {
    const publisher = createBus({ transport: kafkaTransport({ brokers: brokers!, group: `shop${run}-api` }), source: 'shop/orders' })
    const consumer = createBus({ transport: kafkaTransport({ brokers: brokers!, group: `agenda${run}-worker` }), source: 'agenda/tasks', retries: 1, retryDelayMs: 1 })

    const placed: { orderId: string; correlationId?: string }[] = []
    consumer.subscribe(OrderPlaced, (data) => {
      if (data.orderId === 'poison') throw new Error('cannot handle')
      placed.push({ orderId: data.orderId, correlationId: currentContext()?.correlationId })
    })
    await consumer.start()

    // A dead-letter reader, to see the poison message land.
    const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers: brokers! } })
    const dlq = kafka.consumer({ kafkaJS: { groupId: `dlq${run}`, fromBeginning: true } })
    const dead: string[] = []
    await dlq.connect()
    await dlq.subscribe({ topics: [`agenda${run}-worker.dlq`] })
    await dlq.run({ eachMessage: async ({ message }) => void dead.push(message.headers?.['tars-dead-letter-topic']?.toString() ?? '') })

    try {
      await runWithContext({ correlationId: 'req-kafka' }, () => publisher.publish(OrderPlaced, { orderId: 'o-1' }))
      await publisher.publish(OrderPlaced, { orderId: 'poison' })
      await expect(publisher.publish(Interaction, { text: 'x' }, { key: 'agenda.done' })).rejects.toThrow(/keyed/)

      await eventually(() => expect(placed).toEqual([{ orderId: 'o-1', correlationId: 'req-kafka' }]))
      await eventually(() => expect(dead).toEqual([`orders${run}.order-placed`]))
    } finally {
      await dlq.disconnect()
      await consumer.close()
      await publisher.close()
    }
  }, 90_000)

  it('refuses a keyed subscription at startup', async () => {
    const bus = createBus({ transport: kafkaTransport({ brokers: brokers!, group: `keyed${run}` }), source: 'shop/orders' })
    bus.subscribe(Interaction, () => {}, { pattern: 'agenda.#' })
    await expect(bus.start()).rejects.toThrow(/can't filter by routing key/)
    await bus.close()
  })
})

// No broker needed: the producer keeps retrying an address nothing listens on.
it('closes when the broker was never reached', async () => {
  const transport = kafkaTransport({ brokers: ['localhost:1'], group: 'nowhere', config: { logLevel: KafkaJS.logLevel.NOTHING } })
  await transport.close()
}, 15_000)
