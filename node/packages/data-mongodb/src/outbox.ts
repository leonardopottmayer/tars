import { randomUUID } from 'node:crypto'
import { type OutboxStore, requireTransaction } from '@leonardopottmayer/tars-data'
import type { Db } from 'mongodb'
import type { MongoDatabase, MongoStoreOptions } from './database.js'

interface OutboxDocument {
  _id: string
  event_id: string
  event_type: string
  event_version: number
  payload: string
  headers: { contentType: string; routingKey: string; keyed: boolean }
  occurred_at: Date
  created_at: Date
  status: number
  attempts: number
  next_attempt_at: Date | null
  processed_at: Date | null
  error: string | null
}

const PENDING = 0
const DISPATCHED = 1
const DEAD = 2

/** The outbox in a collection, with the field names of the SQL table. Run `createOutboxIndexes` once. */
export function mongoOutbox({ db, unitOfWork }: MongoDatabase, { collection = 'tars_outbox_message' }: MongoStoreOptions = {}): OutboxStore {
  const messages = db.collection<OutboxDocument>(collection)
  return {
    async add(message) {
      const now = new Date()
      await messages.insertOne(
        {
          _id: randomUUID(),
          event_id: message.eventId,
          event_type: message.name,
          event_version: message.version,
          payload: message.body,
          headers: { contentType: message.contentType, routingKey: message.routingKey, keyed: message.keyed },
          occurred_at: new Date(message.occurredAt),
          created_at: now,
          status: PENDING,
          attempts: 0,
          next_attempt_at: now,
          processed_at: null,
          error: null,
        },
        { session: requireTransaction(unitOfWork) },
      )
    },

    // ponytail: one round trip per message; claiming is atomic per document, so it needs no transaction.
    async lease(now, until, batchSize) {
      const leased = []
      while (leased.length < batchSize) {
        const doc = await messages.findOneAndUpdate(
          { status: PENDING, next_attempt_at: { $lte: now } },
          { $set: { next_attempt_at: until } },
          { sort: { next_attempt_at: 1, _id: 1 } },
        )

        if (!doc) break

        leased.push({
          id: doc._id,
          attempts: doc.attempts,
          message: {
            eventId: doc.event_id,
            name: doc.event_type,
            version: doc.event_version,
            occurredAt: doc.occurred_at.toISOString(),
            keyed: doc.headers.keyed,
            routingKey: doc.headers.routingKey,
            contentType: doc.headers.contentType,
            body: doc.payload,
          },
        })
      }

      return leased
    },

    async dispatched(id, now) {
      await messages.updateOne({ _id: id }, { $set: { status: DISPATCHED, processed_at: now, next_attempt_at: null, error: null } })
    },

    async failed(id, attempts, error, nextAttemptAt) {
      await messages.updateOne({ _id: id }, { $set: { status: nextAttemptAt ? PENDING : DEAD, attempts, error, next_attempt_at: nextAttemptAt } })
    },

    async purge(before, batchSize) {
      const ids = (await messages.find({ status: DISPATCHED, processed_at: { $lt: before } }, { projection: { _id: 1 }, limit: batchSize }).toArray()).map(
        (d) => d._id,
      )
      if (ids.length > 0) await messages.deleteMany({ _id: { $in: ids } })
      return ids.length
    },
  }
}

/** The indexes of the outbox: one event once, and the relay's search for due messages. */
export async function createOutboxIndexes(db: Db, collection = 'tars_outbox_message') {
  await db.collection(collection).createIndexes([
    { key: { event_id: 1 }, name: 'ux_tars_outbox_message_event_id', unique: true },
    { key: { next_attempt_at: 1, _id: 1 }, name: 'ix_tars_outbox_message_due', partialFilterExpression: { status: PENDING } },
  ])
}
