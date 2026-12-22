import type { OutgoingMessage } from '@leonardopottmayer/tars-messaging'

/** A message the relay claimed for delivery. */
export interface LeasedMessage {
  /** The outbox row id. */
  readonly id: string
  /** Failed deliveries so far. */
  readonly attempts: number
  readonly message: OutgoingMessage
}

/** Where the outbox lives: a table or collection in the same database as the state the events describe. */
export interface OutboxStore {
  /** Writes `message` in the open transaction of the store's unit of work. */
  add(message: OutgoingMessage): Promise<void>
  /** Claims up to `batchSize` due messages, oldest first, hidden from other relays until `until`. Commits on its own. */
  lease(now: Date, until: Date, batchSize: number): Promise<LeasedMessage[]>
  dispatched(id: string, now: Date): Promise<void>
  /** Records a failed delivery: `nextAttemptAt` is the next try, or null when the message is dead. */
  failed(id: string, attempts: number, error: string, nextAttemptAt: Date | null): Promise<void>
  /** Deletes up to `batchSize` messages dispatched before `before`, and says how many. */
  purge(before: Date, batchSize: number): Promise<number>
}
