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
