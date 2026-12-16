import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MikroORM } from '@mikro-orm/postgresql'
import { PrismaPg } from '@prisma/adapter-pg'
import { pgSchema, text } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/node-postgres'
import knex from 'knex'
import { Kysely, PostgresDialect } from 'kysely'
import { Model } from 'objection'
import pg from 'pg'
import { Sequelize } from 'sequelize'
import { DataSource } from 'typeorm'
import { afterAll, beforeAll } from 'vitest'
import { describeStores } from '../../../test-support/stores.js'
import { drizzleDatabase } from '../src/drizzle.js'
import { postgres } from '../src/index.js'
import { knexDatabase } from '../src/knex.js'
import { kyselyDatabase } from '../src/kysely.js'
import { mikroOrmDatabase } from '../src/mikro-orm.js'
import { prismaDatabase } from '../src/prisma.js'
import { sequelizeDatabase } from '../src/sequelize.js'
import { typeormDatabase } from '../src/typeorm.js'
import { fixture } from './fixture.js'

// Every ORM runs on PostgreSQL, each in a schema of its own: the dialects are covered by drivers.test.ts.
const { POSTGRES_URL } = process.env
const skip = !POSTGRES_URL
const admin = POSTGRES_URL ? new pg.Pool({ connectionString: POSTGRES_URL, max: 2 }) : undefined
const closers: (() => Promise<unknown>)[] = [async () => admin?.end()]
afterAll(() => Promise.all(closers.map((close) => close())))

function onPostgres<Tx>(schema: string, database: Parameters<typeof fixture<Tx>>[0]['database'], write?: (tx: Tx, value: string) => Promise<unknown>) {
  return fixture<Tx>({
    database,
    dialect: 'postgres',
    schema,
    exec: async (sql) => {
      await admin!.query(`create schema if not exists ${schema}`)
      return admin!.query(sql)
    },
    orders: `create table ${schema}.orders (value text)`,
    select: async () => (await admin!.query(`select value from ${schema}.orders`)).rows.map((r) => r.value),
    write,
  })
}

// The Prisma client is generated code: generate it once, before the tests (it is not committed).
beforeAll(() => {
  if (skip || existsSync(new URL('./prisma/generated/client.ts', import.meta.url))) return
  const schema = fileURLToPath(new URL('./prisma/schema.prisma', import.meta.url))
  execFileSync(process.execPath, [fileURLToPath(import.meta.resolve('prisma/build/index.js')), 'generate', '--schema', schema], { stdio: 'ignore' })
}, 120_000)

describeStores(
  'Prisma',
  onPostgres('prisma', async () => {
    // A variable specifier keeps the typecheck off generated code that only exists once the tests ran.
    const generated = './prisma/generated/client.js'
    const { PrismaClient } = await import(generated)
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: POSTGRES_URL! }) })
    closers.push(() => prisma.$disconnect())
    return prismaDatabase(prisma, postgres)
  }),
  { skip },
)

const drizzleOrders = pgSchema('drizzle').table('orders', { value: text() })
describeStores(
  'Drizzle',
  onPostgres(
    'drizzle',
    async () => {
      const pool = new pg.Pool({ connectionString: POSTGRES_URL })
      closers.push(() => pool.end())
      return drizzleDatabase(drizzle(pool), postgres)
    },
    (tx, value) => tx.insert(drizzleOrders).values({ value }),
  ),
  { skip },
)

describeStores(
  'Kysely',
  onPostgres(
    'kysely',
    async () => {
      const db = new Kysely<{ 'kysely.orders': { value: string } }>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: POSTGRES_URL }) }) })
      closers.push(() => db.destroy())
      return kyselyDatabase(db, postgres)
    },
    (tx, value) => tx.insertInto('kysely.orders').values({ value }).execute(),
  ),
  { skip },
)

describeStores(
  'TypeORM',
  onPostgres(
    'typeorm',
    async () => {
      const dataSource = await new DataSource({ type: 'postgres', url: POSTGRES_URL }).initialize()
      closers.push(() => dataSource.destroy())
      return typeormDatabase(dataSource, postgres)
    },
    (manager, value) => manager.createQueryBuilder().insert().into('typeorm.orders', ['value']).values({ value }).execute(),
  ),
  { skip },
)

class Order extends Model {
  static override tableName = 'knex.orders'
  static override idColumn = 'value'
  value!: string
}
describeStores(
  'Knex, with an Objection model',
  onPostgres(
    'knex',
    async () => {
      const db = knex({ client: 'pg', connection: POSTGRES_URL })
      closers.push(() => db.destroy())
      return knexDatabase(db, postgres)
    },
    async (trx, value) => void (await Order.query(trx).insert({ value })),
  ),
  { skip },
)

describeStores(
  'MikroORM',
  onPostgres('mikro', async () => {
    const orm = await MikroORM.init({ clientUrl: POSTGRES_URL, entities: [], discovery: { warnWhenNoEntities: false } })
    closers.push(() => orm.close())
    return mikroOrmDatabase(orm.em, postgres)
  }),
  { skip },
)

describeStores(
  'Sequelize',
  onPostgres('sequelize', async () => {
    const sequelize = new Sequelize(POSTGRES_URL!, { logging: false })
    closers.push(() => sequelize.close())
    return sequelizeDatabase(sequelize, postgres)
  }),
  { skip },
)
