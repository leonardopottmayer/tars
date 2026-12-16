import type { Binding, OutgoingMessage, Transport } from '@leonardopottmayer/tars-messaging'
import { Connection, type ConnectionOptions, type Consumer, ConsumerStatus } from 'rabbitmq-client'

export interface RabbitMqOptions {
  /** `amqp://user:pass@host:5672/vhost`, or the client's connection options. */
  connection: string | ConnectionOptions
  /** This service's queue: every subscription is bound to it. `orders-api`. */
  queue: string
  /** Messages handled at once. Default 10; the prefetch is twice that. */
  concurrency?: number
}

/**
 * The RabbitMQ transport, with the topology of the .NET packages: an exchange named after each event (`fanout` for a
 * broadcast event, `topic` for a keyed one), and one durable queue per service bound to the events it consumes. What
 * fails for good goes to `{queue}.dlq`. Publishing waits for the broker's confirm; the connection reconnects by itself.
 */
export function rabbitMqTransport(options: RabbitMqOptions): Transport & { connection: Connection } {
  const connection = new Connection(options.connection)
  const publisher = connection.createPublisher({ confirm: true, maxAttempts: 3 })
  const declared = new Map<string, Promise<void>>()
  const deadLetters = `${options.queue}.dlq`
  const concurrency = options.concurrency ?? 10
  let consumer: Consumer | undefined

  const exchange = (name: string, keyed: boolean) => ({ exchange: name, type: keyed ? 'topic' : 'fanout', durable: true })
  // Declared once per process; declaring is idempotent on the broker, so other services may declare it too.
  const declare = (name: string, keyed: boolean) => {
    let done = declared.get(name)
    if (!done) {
      done = connection.exchangeDeclare(exchange(name, keyed))
      done.catch(() => declared.delete(name))
      declared.set(name, done)
    }
    return done
  }

  return {
    connection,
    keyedRouting: true,

    async publish(message: OutgoingMessage) {
      await declare(message.name, message.keyed)
      await publisher.send(
        { exchange: message.name, routingKey: message.routingKey, contentType: message.contentType, durable: true },
        Buffer.from(message.body),
      )
    },

    async start(bindings: readonly Binding[], deliver) {
      if (bindings.length === 0) return
      await connection.queueDeclare({ queue: deadLetters, durable: true })
      consumer = connection.createConsumer(
        {
          queue: options.queue,
          queueOptions: {
            durable: true,
            arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': deadLetters },
          },
          concurrency,
          qos: { prefetchCount: concurrency * 2 },
          exchanges: bindings.map((b) => exchange(b.name, b.keyed)),
          // A fanout exchange ignores the key; a topic one without a pattern takes every key.
          queueBindings: bindings.map((b) => ({ exchange: b.name, queue: options.queue, routingKey: b.keyed ? (b.pattern ?? '#') : '' })),
        },
        async (message) => {
          try {
            await deliver({ contentType: message.contentType ?? '', body: Buffer.isBuffer(message.body) ? message.body.toString() : JSON.stringify(message.body) })
            return ConsumerStatus.ACK
          } catch {
            return ConsumerStatus.DROP // to the dead-letter queue
          }
        },
      )
      await new Promise<void>((resolve, reject) => {
        consumer!.once('ready', resolve)
        consumer!.once('error', reject)
      })
    },

    async close() {
      await consumer?.close()
      await publisher.close()
      await connection.close()
    },
  }
}

/** A readiness check for tars-health: fails while the transport's connection is down (it reconnects by itself). */
export const rabbitMqCheck =
  ({ connection }: { connection: Connection }): (() => Promise<void>) =>
  async () => {
    if (!connection.ready) throw new Error('RabbitMQ connection is not ready.')
  }
