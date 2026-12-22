import { unitOfWork } from '@leonardopottmayer/tars-data'
import { QueryTypes, type Sequelize, type Transaction } from 'sequelize'
import { nativePlaceholders, postgres, type SqlDialect } from './dialects.js'
import { returnsRows } from './prisma.js'
import type { SqlDatabase } from './database.js'

/** Any database through Sequelize: models join the transaction from `unitOfWork.transaction()` with `{ transaction }`. */
export function sequelizeDatabase(sequelize: Sequelize, dialect: SqlDialect): SqlDatabase<Transaction> {
  return {
    dialect,
    unitOfWork: unitOfWork((work) => sequelize.transaction((tx) => work(tx))),
    executor: (transaction) => ({
      // Sequelize binds `$1` on every database and turns it into the driver's own.
      query: async (sql, params) => {
        const select = returnsRows(sql)
        const result = await sequelize.query(nativePlaceholders(sql, postgres), {
          bind: [...params],
          transaction,
          type: select ? QueryTypes.SELECT : QueryTypes.RAW,
        })

        return select ? (result as unknown as Record<string, unknown>[]) : []
      },
    }),
  }
}
