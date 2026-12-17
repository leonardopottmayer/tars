import { KafkaJS } from '@confluentinc/kafka-javascript'
import type { Binding, OutgoingMessage, Transport } from '@leonardopottmayer/tars-messaging'

export interface KafkaOptions {
  /** `localhost:9092`. */
  brokers: string[]
  /** This service's consumer group: every subscription is consumed in it. `orders-api`. */
  group: string
  clientId?: string
  /** Creates the topics this service consumes (and its dead-letter topic) when missing. Default true. */
  createTopics?: boolean
  /** More client settings (SASL, SSL...), merged into the KafkaJS-style config. */
  config?: Partial<KafkaJS.KafkaConfig>
}

const CONTENT_TYPE = 'content-type'

/** The Kafka transport, with a probe of its connection for readiness checks. */
export interface KafkaTransport extends Transport {
  /** Lists the topics over the producer's connection: rejects while the brokers can't be reached. */
  ping(): Promise<void>
}

/**
 * The Kafka transport: a topic named after each event, a consumer group per service, the format in the `content-type`
 * header, offsets from the beginning for a new group (at-least-once). What fails for good is copied to `{group}.dlq`,
 * with the original topic in `tars-dead-letter-topic`, and committed. Kafka can't filter by routing key, so keyed
 * events are refused (spec/events.md).
 */
export function kafkaTransport(options: KafkaOptions): KafkaTransport {
  const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers: options.brokers, clientId: options.clientId ?? options.group, ...options.config } })
  const producer = kafka.producer()
  const connected = producer.connect()
  const deadLetters = `${options.group}.dlq`
  let consumer: KafkaJS.Consumer | undefined
  // An admin over the producer's own connection, opened on the first ping; dropped when a ping fails, so the next one
  // connects again.
  let admin: Promise<KafkaJS.Admin> | undefined

  async function createTopics(topics: string[]) {
    const admin = kafka.admin()
    await admin.connect()
    try {
      const existing = new Set(await admin.listTopics())
      const missing = topics.filter((t) => !existing.has(t))
      if (missing.length) await admin.createTopics({ topics: missing.map((topic) => ({ topic })) })
    } finally {
      await admin.disconnect()
    }
  }

  return {
    keyedRouting: false,

    async publish(message: OutgoingMessage) {
      await connected
      await producer.send({ topic: message.name, messages: [{ value: message.body, headers: { [CONTENT_TYPE]: message.contentType } }] })
    },

    async start(bindings: readonly Binding[], deliver) {
      if (bindings.length === 0) return
      const topics = [...new Set(bindings.map((b) => b.name))]
      if (options.createTopics ?? true) await createTopics([...topics, deadLetters])
      await connected
      consumer = kafka.consumer({ kafkaJS: { groupId: options.group, fromBeginning: true } })
      await consumer.connect()
      await consumer.subscribe({ topics })
      await consumer.run({
        eachMessage: async ({ topic, message }) => {
          const contentType = message.headers?.[CONTENT_TYPE]?.toString() ?? ''
          const body = message.value?.toString() ?? ''
          try {
            await deliver({ contentType, body })
          } catch {
            await producer.send({
              topic: deadLetters,
              messages: [{ value: body, headers: { [CONTENT_TYPE]: contentType, 'tars-dead-letter-topic': topic } }],
            })
          }
        },
      })
      // Joining the group takes a moment; wait for partitions, so what is published next isn't missed.
      for (const started = Date.now(); consumer.assignment().length === 0; await new Promise((r) => setTimeout(r, 100)))
        if (Date.now() - started > 30_000) throw new Error(`The consumer group ${options.group} got no partitions in 30 s.`)
    },

    async ping() {
      // The producer connects at creation and, without brokers, keeps retrying: give it 5 s before calling the ping failed.
      admin ??= within(connected, 5_000).then(async () => {
        const a = producer.dependentAdmin()
        await a.connect()
        return a
      })
      try {
        await (await admin).listTopics({ timeout: 5_000 })
      } catch (error) {
        const failed = admin
        admin = undefined
        void failed.then((a) => a.disconnect()).catch(() => {})
        throw error
      }
    },

    async close() {
      await (await admin?.catch(() => undefined))?.disconnect()
      await consumer?.disconnect()
      await Promise.race([connected.catch(() => {}), new Promise((r) => setTimeout(r, 5_000).unref())])
      await producer.disconnect()
    },
  }
}

const within = <T>(work: Promise<T>, ms: number): Promise<T> =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`No answer from Kafka in ${ms} ms.`)), ms).unref())])

/** A readiness check for tars-health: fails while the transport can't reach the brokers. */
export const kafkaCheck =
  (transport: Pick<KafkaTransport, 'ping'>): (() => Promise<void>) =>
  () =>
    transport.ping()
