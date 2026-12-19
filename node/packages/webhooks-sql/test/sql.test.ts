import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { SqlDatabase } from '@leonardopottmayer/tars-data-sql'
import { pgDatabase } from '@leonardopottmayer/tars-data-sql/pg'
import { nodeSqliteDatabase } from '@leonardopottmayer/tars-data-sql/sqlite'
import pg from 'pg'
import { afterAll, describe, expect, it } from 'vitest'
import type { WebhookEvent } from '../../webhooks/src/index.js'
import { sqlWebhooks, type WebhookEndpoint } from '../src/index.js'

const T0 = Date.parse('2026-12-17T13:00:00Z')
const { POSTGRES_URL } = process.env
const pgPool = POSTGRES_URL ? new pg.Pool({ connectionString: POSTGRES_URL }) : undefined
afterAll(() => pgPool?.end())

const statements = (file: string, schema: string) =>
  readFileSync(new URL(`../../../../spec/sql/${file}`, import.meta.url), 'utf8').replace(/--.*$/gm, '').replaceAll('{schema}', schema).split(';').map((s) => s.trim()).filter(Boolean)

// The tables from the shipped script: in memory on SQLite, in a fresh schema on PostgreSQL.
const backends = {
  sqlite: async () => {
    const db = new DatabaseSync(':memory:')
    for (const statement of statements('webhooks.sqlite.sql', 'main')) db.exec(statement)
    return { database: nodeSqliteDatabase(db), prefix: '', count: async (table: string) => Number((db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n) }
  },
  postgres: async () => {
    const schema = `tars_webhooks_${crypto.randomUUID().slice(0, 8)}`
    await pgPool!.query(`create schema ${schema}`)
    for (const statement of statements('webhooks.postgres.sql', schema)) await pgPool!.query(statement)
    return {
      database: pgDatabase(pgPool!),
      prefix: `${schema}.`,
      count: async (table: string) => Number((await pgPool!.query(`select count(*) as n from ${schema}.${table}`)).rows[0].n),
    }
  },
}

describe.each([
  ['sqlite', false],
  ['postgres', !POSTGRES_URL],
] as const)('%s', (backend, skip) => {
async function setup() {
  const { database, prefix, count } = (await backends[backend]()) as { database: SqlDatabase<unknown>; prefix: string; count: (table: string) => Promise<number> }
  let now = T0
  const webhooks = sqlWebhooks(database, { now: () => now, endpointTable: `${prefix}tars_webhook_endpoint`, messageTable: `${prefix}tars_webhook_message` })
  return { database, count, ...webhooks, at: (t: number) => void (now = t) }
}

const endpoint = (id: string, over: Partial<WebhookEndpoint> = {}): WebhookEndpoint => ({
  id,
  url: `https://${id}.example.com/hooks`,
  scheme: 'standard-webhooks',
  eventTypes: [],
  protectedSecret: 'protected',
  createdAt: new Date(T0),
  ...over,
})

const event = (type = 'orders.order-paid'): WebhookEvent => ({
  id: crypto.randomUUID(),
  type,
  version: 1,
  occurredAt: new Date(T0),
  data: { orderId: '42' },
})

it.skipIf(skip)('publishes in the caller transaction to the subscribed, enabled endpoints of the owner', async () => {
  const s = await setup()
  const [all, paid, shipped, off, other] = ['a', 'b', 'c', 'd', 'e'].map(() => crypto.randomUUID()) as [string, string, string, string, string]
  await s.repository.addEndpoint(endpoint(all))
  await s.repository.addEndpoint(endpoint(paid, { eventTypes: ['orders.order-paid', 'orders.order-refunded'] }))
  await s.repository.addEndpoint(endpoint(shipped, { eventTypes: ['orders.order-shipped'] }))
  await s.repository.addEndpoint(endpoint(off, { disabledAt: new Date(T0) }))
  await s.repository.addEndpoint(endpoint(other, { owner: 'tenant-2' }))

  await expect(s.publisher.publish(event())).rejects.toThrow(/No open transaction/)
  await expect(s.database.unitOfWork.run(async () => (await s.publisher.publish(event()), Promise.reject(new Error('rollback'))))).rejects.toThrow('rollback')
  expect((await s.repository.listMessages(all)).length, 'nothing survives a rollback').toBe(0)

  const e = event()
  await s.database.unitOfWork.run(() => s.publisher.publish(e))
  const sent = await Promise.all([all, paid, shipped, off, other].map((id) => s.repository.listMessages(id)))
  expect(sent.map((m) => m.length)).toEqual([1, 1, 0, 0, 0])
  expect(sent[0]![0]).toMatchObject({ webhookId: e.id, eventType: e.type, status: 'pending', attempts: 0 })

  await s.database.unitOfWork.run(() => s.publisher.publish(event(), 'tenant-2'))
  expect(await s.repository.listMessages(other)).toHaveLength(1)
})

it.skipIf(skip)('leases due messages once, records outcomes, and fails and disables as told', async () => {
  const s = await setup()
  const ep = crypto.randomUUID()
  await s.repository.addEndpoint(endpoint(ep, { scheme: 'http-signatures', keyId: 'k', algorithm: 'ed25519' }))
  const e = event()
  await s.database.unitOfWork.run(() => s.publisher.publish(e))

  const [leased] = await s.deliveryStore.lease(new Date(T0), new Date(T0 + 60_000), 10)
  expect(leased).toMatchObject({ webhookId: e.id, attempts: 0, endpoint: { id: ep, scheme: 'http-signatures', keyId: 'k', algorithm: 'ed25519', disabled: false } })
  expect(new TextDecoder().decode(leased!.body)).toContain('"orderId":"42"')
  expect(await s.deliveryStore.lease(new Date(T0), new Date(T0 + 60_000), 10), 'hidden while leased').toHaveLength(0)

  const at = new Date(T0 + 1_000)
  await s.deliveryStore.record([{ messageId: leased!.messageId, endpointId: ep, at, delivered: false, disableEndpoint: false, status: 500, error: 'boom', nextAttemptAt: new Date(T0 + 5_000) }])
  expect((await s.repository.findEndpoint(ep))!.failingSince).toEqual(at)
  expect(await s.deliveryStore.lease(new Date(T0 + 4_999), new Date(T0 + 60_000), 10)).toHaveLength(0)
  const [retry] = await s.deliveryStore.lease(new Date(T0 + 5_000), new Date(T0 + 60_000), 10)
  expect(retry).toMatchObject({ attempts: 1, endpoint: { failingSince: at } })
  await s.deliveryStore.record([{ messageId: retry!.messageId, endpointId: ep, at: new Date(T0 + 5_500), delivered: false, disableEndpoint: false, nextAttemptAt: new Date(T0 + 5_600) }])
  expect((await s.repository.findEndpoint(ep))!.failingSince, 'the run of failures keeps its start').toEqual(at)
  const [retry2] = await s.deliveryStore.lease(new Date(T0 + 5_600), new Date(T0 + 60_000), 10)

  await s.deliveryStore.record([{ messageId: retry2!.messageId, endpointId: ep, at: new Date(T0 + 6_000), delivered: true, disableEndpoint: false, status: 204 }])
  expect((await s.repository.findEndpoint(ep))!.failingSince).toBeUndefined()
  expect((await s.repository.listMessages(ep))[0]).toMatchObject({ status: 'delivered', attempts: 3, lastStatusCode: 204, deliveredAt: new Date(T0 + 6_000) })

  await s.repository.resend(retry2!.messageId)
  const [again] = await s.deliveryStore.lease(new Date(T0), new Date(T0 + 60_000), 10)
  expect(again).toMatchObject({ webhookId: e.id, attempts: 0 })
  await s.deliveryStore.record([{ messageId: again!.messageId, endpointId: ep, at: new Date(T0 + 7_000), delivered: false, disableEndpoint: true, status: 410 }])
  expect((await s.repository.findEndpoint(ep))!.disabledAt).toEqual(new Date(T0 + 7_000))
  expect((await s.repository.listMessages(ep))[0]!.status).toBe('failed')
  expect(await s.deliveryStore.lease(new Date(T0 + 10 * 86_400_000), new Date(T0 + 11 * 86_400_000), 10), 'a failed message is never claimed again').toHaveLength(0)
})

it.skipIf(skip)('updates and removes endpoints, and never records one event twice for an endpoint', async () => {
  const s = await setup()
  const ep = crypto.randomUUID()
  await s.repository.addEndpoint(endpoint(ep, { owner: 'tenant-1' }))
  const found = (await s.repository.findEndpoint(ep))!
  await s.repository.updateEndpoint({ ...found, url: 'https://new.example.com/', eventTypes: ['a.b'], disabledAt: new Date(T0) })
  expect(await s.repository.listEndpoints('tenant-1')).toEqual([{ ...found, url: 'https://new.example.com/', eventTypes: ['a.b'], disabledAt: new Date(T0) }])
  expect(await s.repository.listEndpoints()).toEqual([])

  await s.repository.updateEndpoint({ ...found, disabledAt: undefined })
  const e = event()
  await s.database.unitOfWork.run(() => s.publisher.publish(e, 'tenant-1'))
  await expect(s.database.unitOfWork.run(() => s.publisher.publish(e, 'tenant-1'))).rejects.toThrow(/unique/i)

  await s.repository.removeEndpoint(ep)
  expect(await s.repository.findEndpoint(ep)).toBeUndefined()
  expect(await s.count('tars_webhook_message')).toBe(0)
})

it.skipIf(skip)('purges what was delivered before the cutoff, in batches, and keeps the rest', async () => {
  const s = await setup()
  const ep = crypto.randomUUID()
  await s.repository.addEndpoint(endpoint(ep))
  for (let i = 0; i < 6; i++) await s.database.unitOfWork.run(() => s.publisher.publish(event()))
  const leased = await s.deliveryStore.lease(new Date(T0), new Date(T0 + 60_000), 10)
  expect(leased).toHaveLength(6)
  // Four delivered long ago, one just now, one failed.
  await s.deliveryStore.record(
    leased.map((d, i) =>
      i < 5
        ? { messageId: d.messageId, endpointId: ep, at: new Date(i < 4 ? T0 - 8 * 86_400_000 : T0), delivered: true, disableEndpoint: false, status: 204 }
        : { messageId: d.messageId, endpointId: ep, at: new Date(T0), delivered: false, disableEndpoint: false, status: 500 },
    ),
  )
  // One old delivery is resent: pending again, it must survive.
  await s.repository.resend(leased[0]!.messageId)

  const cutoff = new Date(T0 - 7 * 86_400_000)
  expect(await s.deliveryStore.purge(cutoff, 2)).toBe(2)
  expect(await s.deliveryStore.purge(cutoff, 2)).toBe(1)
  expect(await s.deliveryStore.purge(cutoff, 2)).toBe(0)
  const left = await s.repository.listMessages(ep)
  expect(left.map((m) => m.status).sort()).toEqual(['delivered', 'failed', 'pending'])
})
})
