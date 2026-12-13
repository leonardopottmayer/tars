import Database from 'better-sqlite3'
import mssql from 'mssql'
import { createPool as createMysqlPool } from 'mysql2/promise'
import oracledb from 'oracledb'
import pg from 'pg'
import postgres from 'postgres'
import { afterAll } from 'vitest'
import { describeStores } from '../../../test-support/stores.js'
import { fixture } from './fixture.js'
import { betterSqlite3Database } from '../src/better-sqlite3.js'
import { mssqlDatabase } from '../src/mssql.js'
import { mysql2Database } from '../src/mysql2.js'
import { oracledbDatabase } from '../src/oracledb.js'
import { pgDatabase } from '../src/pg.js'
import { postgresJsDatabase } from '../src/postgres-js.js'

const { POSTGRES_URL, MYSQL_URL, SQLSERVER_URL, ORACLE_URL } = process.env
const closers: (() => Promise<unknown>)[] = []
afterAll(() => Promise.all(closers.map((close) => close())))

const pgPool = POSTGRES_URL ? new pg.Pool({ connectionString: POSTGRES_URL }) : undefined
describeStores(
  'pg',
  fixture({
    database: async () => (closers.push(() => pgPool!.end()), pgDatabase(pgPool!)),
    dialect: 'postgres',
    schema: 'public',
    exec: (sql) => pgPool!.query(sql),
    orders: 'create table public.orders (value text)',
    select: async () => (await pgPool!.query('select value from public.orders')).rows.map((r) => r.value),
  }),
  { skip: !POSTGRES_URL },
)

const sql = POSTGRES_URL ? postgres(POSTGRES_URL, { onnotice: () => {} }) : undefined
describeStores(
  'postgres (Postgres.js)',
  fixture({
    database: async () => (closers.push(() => sql!.end()), postgresJsDatabase(sql!)),
    dialect: 'postgres',
    schema: 'pgjs',
    exec: async (text) => {
      await sql!.unsafe('create schema if not exists pgjs')
      return sql!.unsafe(text)
    },
    orders: 'create table pgjs.orders (value text)',
    select: async () => (await sql!`select value from pgjs.orders`).map((r) => r.value),
  }),
  { skip: !POSTGRES_URL },
)

const mysqlPool = MYSQL_URL ? createMysqlPool({ uri: MYSQL_URL, timezone: 'Z', allowPublicKeyRetrieval: true }) : undefined
describeStores(
  'mysql2',
  fixture({
    database: async () => (closers.push(() => mysqlPool!.end()), mysql2Database(mysqlPool!)),
    dialect: 'mysql',
    schema: 'tars',
    exec: (text) => mysqlPool!.query(text),
    orders: 'create table tars.orders (value text)',
    select: async () => ((await mysqlPool!.query('select value from tars.orders'))[0] as { value: string }[]).map((r) => r.value),
  }),
  { skip: !MYSQL_URL },
)

let mssqlPool: mssql.ConnectionPool | undefined
describeStores(
  'mssql',
  fixture({
    database: async () => {
      mssqlPool = await new mssql.ConnectionPool(SQLSERVER_URL!).connect()
      closers.push(() => mssqlPool!.close())
      return mssqlDatabase(mssqlPool)
    },
    dialect: 'sqlserver',
    schema: 'dbo',
    exec: (text) => mssqlPool!.request().query(text),
    orders: 'create table dbo.orders (value nvarchar(100))',
    select: async () => (await mssqlPool!.request().query<{ value: string }>('select value from dbo.orders')).recordset.map((r) => r.value),
  }),
  { skip: !SQLSERVER_URL },
)

let oraclePool: oracledb.Pool | undefined
const oracleExec = async (text: string) => {
  const connection = await oraclePool!.getConnection()
  try {
    return await connection.execute<{ VALUE: string }>(text, [], { autoCommit: true })
  } finally {
    await connection.close()
  }
}
describeStores(
  'oracledb',
  fixture({
    database: async () => {
      const url = new URL(ORACLE_URL!)
      oraclePool = await oracledb.createPool({
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        connectString: `${url.host}${url.pathname}`,
      })
      closers.push(() => oraclePool!.close(0))
      return oracledbDatabase(oraclePool)
    },
    dialect: 'oracle',
    schema: ORACLE_URL ? decodeURIComponent(new URL(ORACLE_URL).username) : '',
    exec: oracleExec,
    orders: `create table ${ORACLE_URL ? decodeURIComponent(new URL(ORACLE_URL).username) : ''}.orders (value varchar2(100))`,
    select: async () => ((await oracleExec('select value from orders')).rows ?? []).map((r) => (r as unknown as string[])[0]!),
  }),
  { skip: !ORACLE_URL },
)

const sqliteDb = new Database(':memory:')
// A native connection left open can crash the worker on exit (seen on Windows).
closers.push(async () => sqliteDb.close())
describeStores(
  'better-sqlite3',
  fixture({
    database: async () => betterSqlite3Database(sqliteDb),
    dialect: 'sqlite',
    schema: 'main',
    exec: async (text) => sqliteDb.exec(text),
    orders: 'create table main.orders (value text)',
    select: async () => (sqliteDb.prepare('select value from orders').all() as { value: string }[]).map((r) => r.value),
  }),
)
