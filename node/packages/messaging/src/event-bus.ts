import type { EventDefinition } from './events.js'
import type { EventEnvelope, EventFormat } from './envelope.js'
import type { Transport } from './transport.js'

export type EventHandler<T> = (data: T, event: EventEnvelope<T>) => void | Promise<void>

export interface PublishOptions {
  /** The routing suffix of a keyed event: `agenda.task_done` makes `{name}.agenda.task_done`. */
  key?: string
  /** Default: the current tenant (tars-multitenancy). */
  tenantKey?: string
  headers?: Record<string, string>
}

export interface BusOptions {
  transport: Transport
  /** `{application}/{area}` of what this service publishes: `pandora/orders`. */
  source: string
  /** The format events are written in, unless an event says otherwise. Default: the Tars envelope. */
  format?: EventFormat
  /** The formats a consumer reads. Default: the Tars envelope and CloudEvents. */
  formats?: EventFormat[]
  /** Attempts after the first, before an event is dead-lettered. Default 3. */
  retries?: number
  /** The wait before the first retry, doubled on each one. Default 200 ms. */
  retryDelayMs?: number
  /** Called when a delivery fails for good, before it is dead-lettered. */
  onError?: (error: unknown, event: EventEnvelope | undefined) => void
}

/** A handler and what it subscribed to; `pattern` is the full routing key pattern. */
export interface Subscription {
  definition: EventDefinition<any>
  handler: EventHandler<any>
  pattern?: string
}

export interface EventBus {
  publish<T>(event: EventDefinition<T>, data: T, options?: PublishOptions): Promise<void>
  /**
   * Handles an event. `pattern`, for a keyed event, is relative to its name (`agenda.#`). Subscribe before `start`.
   */
  subscribe<T>(event: EventDefinition<T>, handler: EventHandler<T>, options?: { pattern?: string }): void
  start(): Promise<void>
  close(): Promise<void>
}
