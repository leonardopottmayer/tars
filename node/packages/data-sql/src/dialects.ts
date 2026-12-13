/** What changes between SQL databases, for the outbox and inbox queries. Add one for a database Tars doesn't know. */
export interface SqlDialect {
  readonly name: string
  /** The n-th parameter (from 1) in the driver's syntax: `$1`, `?`, `@p1`, `:1`. */
  placeholder(n: number): string
  /**
   * `SELECT columns FROM table WHERE where ORDER BY order`, at most `limit` rows. With `lock`, the rows are locked
   * for the transaction and rows another transaction holds are skipped, so two relays never claim the same message.
   */
  select(query: SelectQuery): string
  /**
   * Optional: claiming in one statement that locks, updates `set` and returns the rows, for databases where a
   * locking SELECT followed by an UPDATE deadlocks between relays (SQL Server). Without it, the store does both.
   */
  claim?(query: SelectQuery & { set: string }): string
  /** How a time is passed in and stored. */
  time(date: Date): unknown
  /** A UUID parameter: `?`, or a cast where a text parameter would not compare as a UUID (or not use the index). */
  readonly uuid: string
}

export interface SelectQuery {
  columns: string
  table: string
  where: string
  order: string
  limit: number
  lock?: boolean
}

const withLimit = (q: SelectQuery, tail: string) =>
  `SELECT ${q.columns} FROM ${q.table} WHERE ${q.where} ORDER BY ${q.order} LIMIT ${positive(q.limit)}${tail}`

/** PostgreSQL, and databases that speak its SQL (CockroachDB, YugabyteDB). */
export const postgres: SqlDialect = {
  name: 'postgres',
  placeholder: (n) => '$' + n,
  select: (q) => withLimit(q, q.lock ? ' FOR UPDATE SKIP LOCKED' : ''),
  time: (date) => date,
  uuid: 'CAST(? AS uuid)',
}

/** MySQL 8 and MariaDB 10.6 or later. */
export const mysql: SqlDialect = {
  name: 'mysql',
  placeholder: () => '?',
  select: (q) => withLimit(q, q.lock ? ' FOR UPDATE SKIP LOCKED' : ''),
  time: (date) => date,
  uuid: '?',
}

/**
 * SQLite. It has one writer at a time, so it has no lock clause: a transaction that claims must start with
 * BEGIN IMMEDIATE, as the Tars connectors do. Times are stored as ISO 8601 text, which sorts in time order.
 */
export const sqlite: SqlDialect = {
  name: 'sqlite',
  placeholder: () => '?',
  select: (q) => withLimit(q, ''),
  time: (date) => date.toISOString(),
  uuid: '?',
}

/** SQL Server and Azure SQL. */
export const sqlServer: SqlDialect = {
  name: 'sqlserver',
  placeholder: (n) => '@p' + n,
  select: (q) =>
    `SELECT TOP (${positive(q.limit)}) ${q.columns} FROM ${q.table}${q.lock ? ' WITH (UPDLOCK, READPAST, ROWLOCK)' : ''} WHERE ${q.where} ORDER BY ${q.order}`,
  time: (date) => date,
  // A text parameter against a uniqueidentifier column scans the table, and scans collide with another relay's locks.
  uuid: 'CAST(? AS uniqueidentifier)',
  // A locking SELECT then an UPDATE deadlocks between relays: SQL Server's queue pattern is one UPDATE over a CTE.
  claim: (q) =>
    `WITH due AS (SELECT TOP (${positive(q.limit)}) * FROM ${q.table} WITH (UPDLOCK, READPAST, ROWLOCK) WHERE ${q.where} ORDER BY ${q.order}) UPDATE due SET ${q.set} OUTPUT ${q.columns
      .split(',')
      .map((c) => `inserted.${c.trim()}`)
      .join(', ')}`,
}

/** Oracle 12c or later. */
export const oracle: SqlDialect = {
  name: 'oracle',
  placeholder: (n) => ':' + n,
  // Oracle refuses FOR UPDATE next to FETCH FIRST: the locking query picks its rows by id from a limited one.
  select: (q) =>
    q.lock
      ? `SELECT ${q.columns} FROM ${q.table} WHERE id IN (SELECT id FROM (SELECT id FROM ${q.table} WHERE ${q.where} ORDER BY ${q.order}) WHERE ROWNUM <= ${positive(q.limit)}) FOR UPDATE SKIP LOCKED`
      : `SELECT ${q.columns} FROM ${q.table} WHERE ${q.where} ORDER BY ${q.order} FETCH FIRST ${positive(q.limit)} ROWS ONLY`,
  time: (date) => date,
  uuid: '?',
}

function positive(n: number) {
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`Expected a positive integer, got ${n}.`)
  return n
}

/** Rewrites the `?` parameters Tars writes into the dialect's own. */
export function nativePlaceholders(sql: string, dialect: SqlDialect) {
  let n = 0
  return sql.replace(/\?/g, () => dialect.placeholder(++n))
}

/** Splits SQL with `?` parameters into the strings of a template literal, for ORMs that take a tagged template. */
export function templateStrings(sql: string): TemplateStringsArray {
  const parts = sql.split('?')
  return Object.assign([...parts], { raw: [...parts] }) as unknown as TemplateStringsArray
}
