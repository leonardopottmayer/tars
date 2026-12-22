import { requireTransaction } from '@leonardopottmayer/tars-data'
import type { SqlDatabase, SqlExecutor } from '@leonardopottmayer/tars-data-sql'

/** Runs work in the unit of work's transaction, and writes times as the dialect does. */
export function sqlRunner<Tx>(database: SqlDatabase<Tx>, now: () => number) {
  const { dialect, unitOfWork } = database
  const run = <T>(work: (sql: SqlExecutor) => Promise<T>) => unitOfWork.run(() => work(database.executor(requireTransaction(unitOfWork))))
  const at = (ms = now()) => dialect.time(new Date(ms))
  return { dialect, run, at }
}

export type SqlRunner = ReturnType<typeof sqlRunner>

// Oracle answers in upper case.
export const column = (row: Record<string, unknown> | undefined, name: string) => row?.[name] ?? row?.[name.toUpperCase()]
// Text, which PostgreSQL reads as a boolean and SQLite stores as an integer.
export const flag = (value: unknown) => (value ? '1' : '0')
export const split = (value: unknown) => String(value ?? '').split(' ').filter(Boolean)
export const optional = (value: unknown) => (value === null || value === undefined ? undefined : String(value))
