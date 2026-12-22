import { unitOfWork } from '@leonardopottmayer/tars-data'
import type { DataSource, EntityManager } from 'typeorm'
import { nativePlaceholders, type SqlDialect } from './dialects.js'
import type { SqlDatabase } from './database.js'

/** Any database through TypeORM: repositories use the entity manager from `unitOfWork.transaction()`. */
export function typeormDatabase(dataSource: DataSource, dialect: SqlDialect): SqlDatabase<EntityManager> {
  return {
    dialect,
    unitOfWork: unitOfWork((work) => dataSource.transaction(work)),
    executor: (manager) => ({
      query: async (sql, params) => {
        const result: unknown = await manager.query(nativePlaceholders(sql, dialect), [...params])
        // Statements that change rows answer driver-specific shapes; only a SELECT's rows matter.
        return Array.isArray(result) && result.every((r) => typeof r === 'object' && r !== null && !Array.isArray(r))
          ? (result as Record<string, unknown>[])
          : []
      },
    }),
  }
}
