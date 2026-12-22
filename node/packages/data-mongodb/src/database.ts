import { type TransactionalUnitOfWork, unitOfWork } from '@leonardopottmayer/tars-data'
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

/** A readiness check for tars-health: a `ping` to the database. */
export const mongoCheck =
  ({ db }: { db: Db }): (() => Promise<void>) =>
  async () => {
    await db.command({ ping: 1 })
  }
