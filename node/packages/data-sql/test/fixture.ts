import { requireTransaction } from '@leonardopottmayer/tars-data'
import { ddl, type StoreFixture } from '../../../test-support/stores.js'
import { type SqlDatabase, sqlInbox, sqlOutbox } from '../src/index.js'

/**
 * The fixture for one database: creates the tables once with the shipped scripts, then each test starts from empty
 * tables. `exec` runs a statement outside the unit of work; `write` writes an application row in the transaction.
 */
export function fixture<Tx>(options: {
  database: () => Promise<SqlDatabase<Tx>>
  dialect: string
  schema: string
  exec: (sql: string) => Promise<unknown>
  orders: string
  select: () => Promise<string[]>
  /** Writes the application row in the transaction; by default with the store's own SQL. */
  write?: (tx: Tx, value: string) => Promise<unknown>
}): () => Promise<StoreFixture> {
  let ready: Promise<SqlDatabase<Tx>> | undefined
  return async () => {
    ready ??= (async () => {
      const database = await options.database()
      for (const table of ['tars_outbox_message', 'tars_inbox_message', 'orders'])
        await options.exec(`drop table ${options.schema}.${table}`).catch(() => {})
      for (const statement of [...(await ddl(`outbox.${options.dialect}`, options.schema)), ...(await ddl(`inbox.${options.dialect}`, options.schema))])
        await options.exec(statement)
      await options.exec(options.orders)
      return database
    })()
    const database = await ready
    for (const table of ['tars_outbox_message', 'tars_inbox_message', 'orders']) await options.exec(`delete from ${options.schema}.${table}`)
    return {
      unitOfWork: database.unitOfWork,
      outbox: sqlOutbox(database, { table: `${options.schema}.tars_outbox_message` }),
      inbox: sqlInbox(database, { table: `${options.schema}.tars_inbox_message` }),
      write: async (value: string) => {
        const tx = requireTransaction(database.unitOfWork)
        if (options.write) await options.write(tx, value)
        else await database.executor(tx).query(`insert into ${options.schema}.orders (value) values (?)`, [value])
      },
      written: options.select,
    }
  }
}
