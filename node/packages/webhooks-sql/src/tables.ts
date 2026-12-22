import { requireTransaction } from '@leonardopottmayer/tars-data'
import type { SqlDatabase, SqlExecutor } from '@leonardopottmayer/tars-data-sql'
import { ENDPOINT_COLUMNS, toEndpoint } from './rows.js'

/** What the repository, the publisher and the delivery store share: the database, the tables and the SQL helpers. */
export function webhookTables<Tx>(database: SqlDatabase<Tx>, endpointTable: string, messageTable: string) {
  const { dialect, unitOfWork } = database
  const run = <T>(work: (sql: SqlExecutor) => Promise<T>) => unitOfWork.run(() => work(database.executor(requireTransaction(unitOfWork))))
  const time = (d: Date | undefined) => (d ? dialect.time(d) : null)
  const inList = (ids: readonly unknown[]) => ids.map(() => dialect.uuid).join(', ')
  const ownerIs = (owner: string | undefined): [string, unknown[]] => (owner === undefined ? ['owner IS NULL', []] : ['owner = ?', [owner]])

  const listEndpoints = (sql: SqlExecutor, owner: string | undefined) => {
    const [where, params] = ownerIs(owner)
    return sql.query(`SELECT ${ENDPOINT_COLUMNS} FROM ${endpointTable} WHERE ${where} ORDER BY created_at`, params).then((r) => r.map(toEndpoint))
  }

  return { database, dialect, unitOfWork, run, time, inList, listEndpoints, endpointTable, messageTable }
}

export type WebhookTables = ReturnType<typeof webhookTables>
