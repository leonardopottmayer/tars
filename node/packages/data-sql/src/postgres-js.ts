import { unitOfWork } from '@leonardopottmayer/tars-data'
import type { Sql, TransactionSql } from 'postgres'
import { nativePlaceholders, postgres, type SqlDialect } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** PostgreSQL through `postgres` (Postgres.js). */
export function postgresJsDatabase(sql: Sql, dialect: SqlDialect = postgres): SqlDatabase<TransactionSql> {
  return {
    dialect,
    unitOfWork: unitOfWork((work) => sql.begin((tx) => work(tx)) as unknown as Promise<never>),
    executor: (tx) => ({ query: async (text, params) => [...(await tx.unsafe(nativePlaceholders(text, dialect), params as never[]))] }),
  }
}
