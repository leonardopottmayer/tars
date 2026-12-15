import { DatabaseSync } from 'node:sqlite'
import { requireTransaction } from '@leonardopottmayer/tars-data'
import { ddl, describeStores } from '../../../test-support/stores.js'
import { sqlInbox, sqlOutbox } from '../src/index.js'
import { nodeSqliteDatabase } from '../src/sqlite.js'

describeStores('node:sqlite', async () => {
  const db = new DatabaseSync(':memory:')
  for (const statement of [...(await ddl('outbox.sqlite', 'main')), ...(await ddl('inbox.sqlite', 'main'))]) db.exec(statement)
  db.exec('create table orders (value text)')
  const database = nodeSqliteDatabase(db)
  return {
    unitOfWork: database.unitOfWork,
    outbox: sqlOutbox(database),
    inbox: sqlInbox(database),
    write: async (value) => void requireTransaction(database.unitOfWork).prepare('insert into orders values (?)').run(value),
    written: async () => db.prepare('select value from orders').all().map((r) => String(r.value)),
  }
})
