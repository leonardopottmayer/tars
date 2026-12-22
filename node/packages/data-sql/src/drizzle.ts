import { unitOfWork } from '@leonardopottmayer/tars-data'
import { sql as tag } from 'drizzle-orm'
import { type SqlDialect, templateStrings } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** What Tars uses of a Drizzle database or transaction, on any of its drivers. */
export interface DrizzleLike {
  transaction<T>(work: (tx: any) => Promise<T>): Promise<T>
}

/**
 * Any database through Drizzle: repositories use the transaction from `unitOfWork.transaction()`. Drizzle's
 * better-sqlite3 driver can't run async transactions: use `betterSqlite3Database` there.
 */
export function drizzleDatabase<Db extends DrizzleLike>(db: Db, dialect: SqlDialect): SqlDatabase<Parameters<Parameters<Db['transaction']>[0]>[0]> {
  return {
    dialect,
    unitOfWork: unitOfWork((work) => db.transaction(work)),
    executor: (tx) => ({
      query: async (text, params) => {
        const query = tag(templateStrings(text), ...params)
        const result = 'execute' in tx ? await tx.execute(query) : await tx.all(query)
        if (Array.isArray(result)) return Array.isArray(result[0]) ? result[0] : result.every(isRow) ? result : []
        return result?.rows ?? []
      },
    }),
  }
}

const isRow = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)
