import { unitOfWork } from '@leonardopottmayer/tars-data'
import { type Kysely, sql as tag, type Transaction } from 'kysely'
import { type SqlDialect, templateStrings } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** Any database through Kysely: repositories use the transaction from `unitOfWork.transaction()`. */
export function kyselyDatabase<DB>(db: Kysely<DB>, dialect: SqlDialect): SqlDatabase<Transaction<DB>> {
  return {
    dialect,
    unitOfWork: unitOfWork((work) => db.transaction().execute(work)),
    executor: (tx) => ({
      query: async (text, params) => (await tag<Record<string, unknown>>(templateStrings(text), ...params).execute(tx)).rows,
    }),
  }
}
