import { unitOfWork } from '@leonardopottmayer/tars-data'
import type { Pool, PoolConnection } from 'mysql2/promise'
import { mysql, nativePlaceholders, type SqlDialect } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** MySQL and MariaDB through `mysql2/promise`: each transaction takes a connection from the pool. */
export function mysql2Database(pool: Pool, dialect: SqlDialect = mysql): SqlDatabase<PoolConnection> {
  return {
    dialect,
    unitOfWork: unitOfWork(async (work) => {
      const connection = await pool.getConnection()
      try {
        await connection.beginTransaction()
        const result = await work(connection)
        await connection.commit()
        return result
      } catch (error) {
        await connection.rollback().catch(() => {})
        throw error
      } finally {
        connection.release()
      }
    }),
    executor: (tx) => ({
      query: async (sql, params) => {
        const [rows] = await tx.query(nativePlaceholders(sql, dialect), [...params] as never[])
        return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []
      },
    }),
  }
}
