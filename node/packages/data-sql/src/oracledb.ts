import { unitOfWork } from '@leonardopottmayer/tars-data'
import oracledb from 'oracledb'
import { nativePlaceholders, oracle, type SqlDialect } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** Oracle through `oracledb`: each transaction takes a connection from the pool. Large text comes back as strings. */
export function oracledbDatabase(pool: oracledb.Pool, dialect: SqlDialect = oracle): SqlDatabase<oracledb.Connection> {
  return {
    dialect,
    unitOfWork: unitOfWork(async (work) => {
      const connection = await pool.getConnection()
      try {
        const result = await work(connection)
        await connection.commit()
        return result
      } catch (error) {
        await connection.rollback().catch(() => {})
        throw error
      } finally {
        await connection.close()
      }
    }),
    executor: (tx) => ({
      query: async (sql, params) =>
        (
          await tx.execute<Record<string, unknown>>(nativePlaceholders(sql, dialect), params as unknown[], {
            outFormat: oracledb.OUT_FORMAT_OBJECT,
            autoCommit: false,
            fetchTypeHandler: (meta) => (meta.dbType === oracledb.DB_TYPE_CLOB ? { type: oracledb.STRING } : undefined),
          })
        ).rows ?? [],
    }),
  }
}
