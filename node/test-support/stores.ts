import { randomUUID } from 'node:crypto'
import type { InboxStore, OutboxStore, UnitOfWork } from '@leonardopottmayer/tars-data'
import type { OutgoingMessage } from '@leonardopottmayer/tars-messaging'
import { describe, expect, it } from 'vitest'

export interface StoreFixture {
  unitOfWork: UnitOfWork
  outbox: OutboxStore
  inbox: InboxStore
  /** Writes a row of the application's own, in the open transaction, to check it commits with the outbox. */
  write(value: string): Promise<void>
  /** The application rows that committed. */
  written(): Promise<string[]>
}

const message = (name = 'orders.order-placed'): OutgoingMessage => ({
  eventId: randomUUID(),
  name,
  version: 2,
  occurredAt: '2026-12-13T10:00:00.123Z',
  keyed: true,
  routingKey: `${name}.eu.premium`,
  contentType: 'application/vnd.tars.event+json',
  body: JSON.stringify({ hello: 'wörld' }),
})

const later = (ms: number) => new Date(Date.now() + ms)

/**
 * The behaviour every outbox and inbox store must have, run against a real database. `fixture` gives a store over
 * empty tables.
 */
export function describeStores(name: string, fixture: () => Promise<StoreFixture>, options: { skip?: boolean } = {}) {
  describe.skipIf(options.skip)(name, () => {
    it('commits outbox messages with the state change, and rolls both back together', async () => {
      const { unitOfWork, outbox, write, written } = await fixture()
      const kept = message()
      await unitOfWork.run(async () => {
        await write('order 1')
        await outbox.add(kept)
      })
      await expect(
        unitOfWork.run(async () => {
          await write('order 2')
          await outbox.add(message())
          throw new Error('rollback')
        }),
      ).rejects.toThrow('rollback')

      expect(await written()).toEqual(['order 1'])
      const leased = await outbox.lease(later(1_000), later(60_000), 10)
      expect(leased.map((l) => l.message)).toEqual([kept])
      expect(leased[0]!.attempts).toBe(0)
      expect(await outbox.lease(later(1_000), later(60_000), 10)).toEqual([])
    })

    it('hides leased messages until the lease ends, retries failures and stops at dead or dispatched', async () => {
      const { unitOfWork, outbox } = await fixture()
      const [a, b, c] = [message(), message(), message()]
      await unitOfWork.run(async () => {
        for (const m of [a, b, c]) await outbox.add(m)
      })

      const first = await outbox.lease(later(1_000), later(60_000), 10)
      expect(first).toHaveLength(3)
      const id = (m: OutgoingMessage) => first.find((l) => l.message.eventId === m.eventId)!.id
      await outbox.dispatched(id(a), new Date())
      await outbox.failed(id(b), 1, 'broker down', later(5_000))
      await outbox.failed(id(c), 8, 'broker down for good', null)

      expect(await outbox.lease(later(1_000), later(60_000), 10)).toEqual([])
      const retried = await outbox.lease(later(10_000), later(60_000), 10)
      expect(retried.map((l) => [l.message.eventId, l.attempts])).toEqual([[b.eventId, 1]])
      expect(await outbox.lease(later(120_000), later(180_000), 10)).toHaveLength(1)

      expect(await outbox.purge(later(1_000), 10)).toBe(1)
      expect(await outbox.purge(later(1_000), 10)).toBe(0)
    })

    it('never gives the same message to two relays at once', async () => {
      const { unitOfWork, outbox } = await fixture()
      await unitOfWork.run(async () => {
        for (let i = 0; i < 10; i++) await outbox.add(message())
      })
      const batches = await Promise.all([1, 2, 3].map(() => outbox.lease(later(1_000), later(60_000), 4)))
      const ids = batches.flat().map((l) => l.id)
      expect(new Set(ids).size).toBe(ids.length)
      const rest = await outbox.lease(later(1_000), later(60_000), 10)
      expect(ids.length + rest.length).toBe(10)
    })

    it('records an event once per consumer, and not when the handler rolls back', async () => {
      const { unitOfWork, inbox } = await fixture()
      const eventId = randomUUID()
      const claim = (consumer: string) => inbox.claim(consumer, eventId, 'orders.order-placed', new Date())

      await expect(
        unitOfWork.run(async () => {
          expect(await claim('billing.charge')).toBe(true)
          throw new Error('handler failed')
        }),
      ).rejects.toThrow('handler failed')
      expect(await unitOfWork.run(() => claim('billing.charge'))).toBe(true)
      expect(await unitOfWork.run(() => claim('billing.charge'))).toBe(false)
      expect(await unitOfWork.run(() => claim('shipping.reserve'))).toBe(true)
    })
  })
}

/** Reads a DDL script from tars-data-sql and fills in the schema. */
export async function ddl(script: string, schema: string) {
  const { readFile } = await import('node:fs/promises')
  const text = await readFile(new URL(`../packages/data-sql/sql/${script}.sql`, import.meta.url), 'utf8')
  return text
    .replace(/--.*$/gm, '')
    .replaceAll('{schema}', schema)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
}
