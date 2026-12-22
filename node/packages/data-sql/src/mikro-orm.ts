import { unitOfWork } from '@leonardopottmayer/tars-data'
import type { EntityManager } from '@mikro-orm/core'
import type { SqlDialect } from './dialects.js'
import type { SqlDatabase } from './database.js'

/**
 * Any SQL database through MikroORM: repositories use the forked entity manager from `unitOfWork.transaction()`,
 * and its changes flush when the unit of work commits. MikroORM writes parameters `?` on every database.
 */
export function mikroOrmDatabase(em: EntityManager, dialect: SqlDialect): SqlDatabase<EntityManager> {
  return {
    dialect,
    unitOfWork: unitOfWork((work) => em.transactional((tx) => work(tx))),
    executor: (tx) => ({
      query: async (sql, params) => {
        const connection = tx.getConnection() as unknown as {
          execute(sql: string, params: unknown[], method: 'all', ctx: unknown): Promise<Record<string, unknown>[]>
        }
        const rows = await connection.execute(sql, [...params], 'all', tx.getTransactionContext())
        return Array.isArray(rows) ? rows : []
      },
    }),
  }
}
