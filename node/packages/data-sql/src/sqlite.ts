import type { DatabaseSync } from 'node:sqlite'
import { unitOfWork } from '@leonardopottmayer/tars-data'
import { sqlite } from './dialects.js'
import type { SqlDatabase } from './database.js'

/**
 * SQLite through `node:sqlite`, built into Node. One connection runs one transaction at a time, so `run` waits for
 * the transaction before it; each one starts with BEGIN IMMEDIATE, which takes the write lock up front.
 */
export function nodeSqliteDatabase(db: DatabaseSync): SqlDatabase<DatabaseSync> {
  return {
    dialect: sqlite,
    unitOfWork: unitOfWork(serialized(db)),
    executor: (tx) => ({ query: async (sql, params) => tx.prepare(sql).all(...(params as never[])) as Record<string, unknown>[] }),
  }
}

/** A transactor for SQLite drivers that share one connection: transactions take turns, each BEGIN IMMEDIATE. */
export function serialized<Tx extends { exec(sql: string): unknown }>(connection: Tx) {
  let queue: Promise<unknown> = Promise.resolve()
  return <T>(work: (tx: Tx) => Promise<T>): Promise<T> => {
    const turn = queue.then(async () => {
      connection.exec('BEGIN IMMEDIATE')
      try {
        const result = await work(connection)
        connection.exec('COMMIT')
        return result
      } catch (error) {
        connection.exec('ROLLBACK')
        throw error
      }
    })

    queue = turn.catch(() => {})

    return turn
  }
}
