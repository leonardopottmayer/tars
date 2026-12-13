import type { EventHandler } from '@leonardopottmayer/tars-messaging'
import type { UnitOfWork } from './unit-of-work.js'

/** Where a consumer records the events it processed: in the same database as its own changes. */
export interface InboxStore {
  /** In the open transaction: records that `consumer` processed the event, or says false when it already had. */
  claim(consumer: string, eventId: string, eventType: string, now: Date): Promise<boolean>
}

export interface InboxOptions {
  /** The unit of work of the inbox's database. The handler runs inside it. */
  unitOfWork: UnitOfWork
  inbox: InboxStore
  /** Who processes: one name per handler, stable across deploys, such as `billing.charge-order`. */
  consumer: string
}

/**
 * Wraps a handler so each event is processed once per consumer, though the broker delivers at least once: the
 * handler's changes and the inbox record commit together, and a redelivery finds the record and is skipped.
 */
export function withInbox({ unitOfWork, inbox, consumer }: InboxOptions) {
  return <T>(handler: EventHandler<T>): EventHandler<T> =>
    (data, event) =>
      unitOfWork.run(async () => {
        if (await inbox.claim(consumer, event.id, event.name, new Date())) await handler(data, event)
      })
}
