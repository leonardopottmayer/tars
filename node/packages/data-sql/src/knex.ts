import { unitOfWork } from '@leonardopottmayer/tars-data'
import type { Knex } from 'knex'
import type { SqlDialect } from './dialects.js'
import type { SqlDatabase } from './database.js'

/**
 * Any database through Knex, and so through Objection, which runs on it: repositories use the transaction from
 * `unitOfWork.transaction()` (`Model.query(trx)` in Objection).
 */
export function knexDatabase(knex: Knex, dialect: SqlDialect): SqlDatabase<Knex.Transaction> {
  return {
    dialect,
    unitOfWork: unitOfWork((work) => knex.transaction(work)),
    executor: (trx) => ({ query: async (sql, params) => rowsOf(await trx.raw(sql, [...params] as Knex.RawBinding[])) }),
  }
}

// What raw answers depends on the driver: { rows } (pg), [rows, fields] (mysql), or the rows.
export function rowsOf(result: any): Record<string, unknown>[] {
  if (Array.isArray(result?.rows)) return result.rows
  if (!Array.isArray(result)) return []
  if (Array.isArray(result[0])) return result[0]
  return result.every((r) => typeof r === 'object' && r !== null && !Array.isArray(r) && !('affectedRows' in r)) ? result : []
}
