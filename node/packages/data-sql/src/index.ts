export { mysql, nativePlaceholders, oracle, postgres, type SelectQuery, type SqlDialect, sqlite, sqlServer, templateStrings } from './dialects.js'
export { type SqlDatabase, type SqlExecutor, sqlInbox, sqlOutbox, type SqlStoreOptions } from './stores.js'

import type { SqlDatabase } from './stores.js'

/** A readiness check for tars-health: `SELECT 1` in a transaction of the database. */
export const sqlCheck =
  (db: SqlDatabase): (() => Promise<void>) =>
  () =>
    db.unitOfWork.run(async () => {
      await db.executor(db.unitOfWork.transaction()).query(db.dialect.name === 'oracle' ? 'SELECT 1 FROM DUAL' : 'SELECT 1', [])
    })
