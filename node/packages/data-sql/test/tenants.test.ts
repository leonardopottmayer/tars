import { DatabaseSync } from 'node:sqlite'
import { outboxRelay, outboxTransport, requireTransaction } from '@leonardopottmayer/tars-data'
import { createBus, defineEvent, memoryTransport } from '@leonardopottmayer/tars-messaging'
import { currentTenant, forEachTenant, forTenant, runWithTenant } from '@leonardopottmayer/tars-multitenancy'
import { expect, it } from 'vitest'
import { ddl } from '../../../test-support/stores.js'
import { sqlOutbox } from '../src/index.js'
import { nodeSqliteDatabase } from '../src/sqlite.js'

const OrderPlaced = defineEvent<{ orderId: string }>({ name: 'orders.order-placed' })

// A database per tenant: each one has its own orders and its own outbox, reached through the current tenant.
it('writes each tenant to its database, and relays each outbox as its tenant', async () => {
  const files = new Map<string, DatabaseSync>()
  const schema = await ddl('outbox.sqlite', 'main')
  const tenantDb = forTenant((key) => {
    const db = new DatabaseSync(':memory:')
    for (const statement of schema) db.exec(statement)
    db.exec('create table orders (id text)')
    files.set(key, db)
    const database = nodeSqliteDatabase(db)
    return { unitOfWork: database.unitOfWork, outbox: sqlOutbox(database) }
  })
  const unitOfWork = forTenant(() => tenantDb.unitOfWork)
  const outbox = forTenant(() => tenantDb.outbox)

  const broker = memoryTransport()
  const bus = createBus({ transport: outboxTransport({ transport: broker, outbox, unitOfWork }), source: 'shop/orders', retries: 0 })
  const seen: string[] = []
  bus.subscribe(OrderPlaced, (data, event) => void seen.push(`${data.orderId}:${event.tenantKey}:${currentTenant()?.key}`))
  await bus.start()

  for (const [key, orderId] of [['acme', 'o-1'], ['globex', 'o-2'], ['acme', 'o-3']] as const)
    await runWithTenant(key, () =>
      unitOfWork.run(async () => {
        requireTransaction(unitOfWork).prepare('insert into orders values (?)').run(orderId)
        await bus.publish(OrderPlaced, { orderId })
      }),
    )
  const count = (key: string, table: string) => Number(files.get(key)!.prepare(`select count(*) as n from ${table}`).get()!.n)
  expect([count('acme', 'orders'), count('acme', 'tars_outbox_message'), count('globex', 'orders'), count('globex', 'tars_outbox_message')]).toEqual([2, 2, 1, 1])
  expect(seen).toEqual([])

  const relays: ReturnType<typeof outboxRelay>[] = []
  await forEachTenant(['acme', 'globex'], () => {
    const relay = outboxRelay({ outbox, transport: broker, pollingIntervalMs: 10 })
    relay.start() // its timers keep the tenant it started as
    relays.push(relay)
  })
  await expect.poll(() => seen.length).toBe(3)
  await Promise.all(relays.map((r) => r.stop()))
  expect(seen.sort()).toEqual(['o-1:acme:acme', 'o-2:globex:globex', 'o-3:acme:acme'])
})
