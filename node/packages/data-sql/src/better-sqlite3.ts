import { unitOfWork } from '@leonardopottmayer/tars-data'
import type { Database } from 'better-sqlite3'
import { sqlite } from './dialects.js'
import { serialized } from './sqlite.js'
import type { SqlDatabase } from './database.js'

/** SQLite through `better-sqlite3`. Transactions on the connection take turns, each BEGIN IMMEDIATE. */
export function betterSqlite3Database(db: Database): SqlDatabase<Database> {
  return {
    dialect: sqlite,
    unitOfWork: unitOfWork(serialized(db)),
    executor: (tx) => ({
      query: async (sql, params) => {
        const statement = tx.prepare(sql)
        if (statement.reader) return statement.all(...params) as Record<string, unknown>[]
        statement.run(...params)
        return []
      },
    }),
  }
}
