import type { KafkaJS } from '@confluentinc/kafka-javascript'
import type { Transport } from '@leonardopottmayer/tars-messaging'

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

/** The Kafka transport, with a probe of its connection for readiness checks. */
export interface KafkaTransport extends Transport {
  /** Lists the topics over the producer's connection: rejects while the brokers can't be reached. */
  ping(): Promise<void>
}
