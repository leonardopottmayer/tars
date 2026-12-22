import { unitOfWork } from '@leonardopottmayer/tars-data'
import mssql from 'mssql'
import { nativePlaceholders, type SqlDialect, sqlServer } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** SQL Server and Azure SQL through `mssql` (tedious). Times are sent as datetime2, in UTC. */
export function mssqlDatabase(pool: mssql.ConnectionPool, dialect: SqlDialect = sqlServer): SqlDatabase<mssql.Transaction> {
  return {
    dialect,
    unitOfWork: unitOfWork(async (work) => {
      const tx = new mssql.Transaction(pool)
      await tx.begin()

      try {
        const result = await work(tx)
        await tx.commit()
        return result
      } catch (error) {
        await tx.rollback().catch(() => {})
        throw error
      }
    }),
    executor: (tx) => ({
      query: async (sql, params) => {
        const request = new mssql.Request(tx)
        params.forEach((value, i) =>
          value instanceof Date ? request.input(`p${i + 1}`, mssql.DateTime2(3), value) : request.input(`p${i + 1}`, value),
        )
        return (await request.query(nativePlaceholders(sql, dialect))).recordset ?? []
      },
    }),
  }
}
