import { type InboxStore, requireTransaction } from '@leonardopottmayer/tars-data'
import type { MongoDatabase, MongoStoreOptions } from './database.js'

interface InboxDocument {
  _id: { consumer: string; event_id: string }
  event_type: string
  processed_at: Date
}

/** The inbox in a collection, keyed by consumer and event. Tars never deletes its documents: a TTL index can. */
export function mongoInbox({ db, unitOfWork }: MongoDatabase, { collection = 'tars_inbox_message' }: MongoStoreOptions = {}): InboxStore {
  const processed = db.collection<InboxDocument>(collection)
  return {
    async claim(consumer, eventId, eventType, now) {
      const session = requireTransaction(unitOfWork)
      const _id = { consumer, event_id: eventId }
      if (await processed.findOne({ _id }, { session })) return false

      // A concurrent delivery of the same event conflicts here, rolls back, and is skipped on retry.
      await processed.insertOne({ _id, event_type: eventType, processed_at: now }, { session })

      return true
    },
  }
}
