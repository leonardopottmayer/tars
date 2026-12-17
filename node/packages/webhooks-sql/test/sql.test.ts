import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { nodeSqliteDatabase } from '@leonardopottmayer/tars-data-sql/sqlite'
import { expect, it } from 'vitest'
import type { WebhookEvent } from '../../webhooks/src/index.js'
import { sqlWebhooks, type WebhookEndpoint } from '../src/index.js'

const T0 = Date.parse('2026-12-17T13:00:00Z')

function setup() {
  const db = new DatabaseSync(':memory:')
  const script = readFileSync(new URL('../sql/webhooks.sqlite.sql', import.meta.url), 'utf8')
  for (const statement of script.replace(/--.*$/gm, '').replaceAll('{schema}', 'main').split(';').map((s) => s.trim()).filter(Boolean)) db.exec(statement)
  const database = nodeSqliteDatabase(db)
  let now = T0
  const webhooks = sqlWebhooks(database, { now: () => now })
  return { db, database, ...webhooks, at: (t: number) => void (now = t) }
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

it('publishes in the caller transaction to the subscribed, enabled endpoints of the owner', async () => {
  const s = setup()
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

it('leases due messages once, records outcomes, and fails and disables as told', async () => {
  const s = setup()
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

it('updates and removes endpoints, and never records one event twice for an endpoint', async () => {
  const s = setup()
  const ep = crypto.randomUUID()
  await s.repository.addEndpoint(endpoint(ep, { owner: 'tenant-1' }))
  const found = (await s.repository.findEndpoint(ep))!
  await s.repository.updateEndpoint({ ...found, url: 'https://new.example.com/', eventTypes: ['a.b'], disabledAt: new Date(T0) })
  expect(await s.repository.listEndpoints('tenant-1')).toEqual([{ ...found, url: 'https://new.example.com/', eventTypes: ['a.b'], disabledAt: new Date(T0) }])
  expect(await s.repository.listEndpoints()).toEqual([])

  await s.repository.updateEndpoint({ ...found, disabledAt: undefined })
  const e = event()
  await s.database.unitOfWork.run(() => s.publisher.publish(e, 'tenant-1'))
  await expect(s.database.unitOfWork.run(() => s.publisher.publish(e, 'tenant-1'))).rejects.toThrow(/UNIQUE/)

  await s.repository.removeEndpoint(ep)
  expect(await s.repository.findEndpoint(ep)).toBeUndefined()
  expect(s.db.prepare('select count(*) as n from tars_webhook_message').get()).toEqual({ n: 0 })
})
