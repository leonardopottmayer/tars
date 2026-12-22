import { unitOfWork } from '@leonardopottmayer/tars-data'
import type { Pool, PoolClient } from 'pg'
import { nativePlaceholders, postgres, type SqlDialect } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** PostgreSQL through `pg` (node-postgres): each transaction takes a client from the pool. */
export function pgDatabase(pool: Pool, dialect: SqlDialect = postgres): SqlDatabase<PoolClient> {
  return {
    dialect,
    unitOfWork: unitOfWork(async (work) => {
      const client = await pool.connect()
      let broken: Error | undefined

      try {
        await client.query('BEGIN')
        const result = await work(client)
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK').catch((e: Error) => (broken = e))
        throw error
      } finally {
        client.release(broken)
      }
    }),
    executor: (tx) => ({ query: async (sql, params) => (await tx.query(nativePlaceholders(sql, dialect), params as unknown[])).rows }),
  }
}
