import { randomUUID } from 'node:crypto'
import {
  type InboxStore,
  type OutboxStore,
  requireTransaction,
  type TransactionalUnitOfWork,
  unitOfWork,
} from '@leonardopottmayer/tars-data'
import type { ClientSession, Db, MongoClient, TransactionOptions } from 'mongodb'

/** A MongoDB database: its unit of work hands out the session of the open transaction. */
export interface MongoDatabase {
  readonly db: Db
  readonly unitOfWork: TransactionalUnitOfWork<ClientSession>
}

/**
 * MongoDB, with transactions (a replica set or a sharded cluster). Repositories pass the session from
 * `unitOfWork.transaction()` to every operation, as `{ session }`, Mongoose models included. The driver retries the
 * whole unit of work on transient transaction errors, so keep side effects outside the database out of it.
 */
export function mongoDatabase(client: MongoClient, db: Db, options?: TransactionOptions): MongoDatabase {
  return {
    db,
    unitOfWork: unitOfWork((work) => client.withSession((session) => session.withTransaction(() => work(session), options))),
  }
}

export interface MongoStoreOptions {
  /** The collection. Defaults to the table name Tars uses on SQL databases. */
  collection?: string
}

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

/** A readiness check for tars-health: a `ping` to the database. */
export const mongoCheck =
  ({ db }: { db: Db }): (() => Promise<void>) =>
  async () => {
    await db.command({ ping: 1 })
  }
