import type { ConnectionOptions } from 'rabbitmq-client'

export interface RabbitMqOptions {
  /** `amqp://user:pass@host:5672/vhost`, or the client's connection options. */
  connection: string | ConnectionOptions
  /** This service's queue: every subscription is bound to it. `orders-api`. */
  queue: string
  /** Messages handled at once. Default 10; the prefetch is twice that. */
  concurrency?: number
}
