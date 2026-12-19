import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pgDatabase } from '@leonardopottmayer/tars-data-sql/pg'
import { nodeSqliteDatabase } from '@leonardopottmayer/tars-data-sql/sqlite'
import pg from 'pg'
import { afterAll } from 'vitest'
import { sqlAdapter } from '../src/sql.js'

export const { POSTGRES_URL } = process.env
const pgPool = POSTGRES_URL ? new pg.Pool({ connectionString: POSTGRES_URL }) : undefined
afterAll(() => pgPool?.end())

const statements = (file: string, schema: string) =>
  readFileSync(new URL(`../../../../spec/sql/${file}`, import.meta.url), 'utf8').replace(/--.*$/gm, '').replaceAll('{schema}', schema).split(';').map((s) => s.trim()).filter(Boolean)

export function sqlite(now: () => number) {
  const db = new DatabaseSync(':memory:')
  for (const statement of statements('identity-provider.sqlite.sql', 'main')) db.exec(statement)
  return sqlAdapter(nodeSqliteDatabase(db), { now })
}

export async function postgres(now: () => number) {
  const schema = `tars_idp_${crypto.randomUUID().slice(0, 8)}`
  await pgPool!.query(`create schema ${schema}`)
  for (const statement of statements('identity-provider.postgres.sql', schema)) await pgPool!.query(statement)
  return sqlAdapter(pgDatabase(pgPool!), { now, clientTable: `${schema}.tars_idp_client`, consentTable: `${schema}.tars_idp_consent`, artifactTable: `${schema}.tars_idp_artifact` })
}
