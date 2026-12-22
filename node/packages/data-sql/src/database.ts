import type { TransactionalUnitOfWork } from '@leonardopottmayer/tars-data'
import type { SqlDialect } from './dialects.js'

/** Runs SQL inside a transaction. Parameters are written `?`; the connector turns them into its driver's syntax. */
export interface SqlExecutor {
  /** Runs one statement and resolves to its rows (none for a statement that returns none). */
  query(sql: string, params: readonly unknown[]): Promise<Record<string, unknown>[]>
}

/** A SQL database seen through one driver or ORM: how it opens transactions and runs SQL in them. */
export interface SqlDatabase<Tx = unknown> {
  readonly dialect: SqlDialect
  readonly unitOfWork: TransactionalUnitOfWork<Tx>
  executor(tx: Tx): SqlExecutor
}

export interface SqlStoreOptions {
  /** The table, with its schema when it has one: `orders.tars_outbox_message`. */
  table?: string
}

/** A readiness check for tars-health: `SELECT 1` in a transaction of the database. */
export const sqlCheck =
  (db: SqlDatabase): (() => Promise<void>) =>
  () =>
    db.unitOfWork.run(async () => {
      await db.executor(db.unitOfWork.transaction()).query(db.dialect.name === 'oracle' ? 'SELECT 1 FROM DUAL' : 'SELECT 1', [])
    })
