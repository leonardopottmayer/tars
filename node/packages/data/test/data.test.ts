import { createBus, defineEvent, memoryTransport, type OutgoingMessage, type Transport } from '@leonardopottmayer/tars-messaging'
import { describe, expect, it } from 'vitest'
import {
  type InboxStore,
  type LeasedMessage,
  outboxRelay,
  type OutboxStore,
  outboxTransport,
  requireTransaction,
  unitOfWork,
  withInbox,
} from '../src/index.js'

// A database in memory: a transaction stages its writes and commit applies them.
function memoryDatabase() {
  const committed = { outbox: [] as Row[], inbox: new Set<string>(), log: [] as string[] }
  type Tx = { outbox: Row[]; inbox: Set<string>; log: string[] }
  const uow = unitOfWork<Tx>(async (work) => {
    const tx: Tx = { outbox: [], inbox: new Set(), log: [] }
    const result = await work(tx)
    committed.outbox.push(...tx.outbox)
    tx.inbox.forEach((k) => committed.inbox.add(k))
    committed.log.push(...tx.log)
    return result
  })
  const outbox: OutboxStore = {
    async add(message) {
      requireTransaction(uow).outbox.push({ id: String(committed.outbox.length + 1), attempts: 0, message, status: 'pending', due: 0 })
    },
    async lease(now, until, batchSize) {
      const due = committed.outbox.filter((r) => r.status === 'pending' && r.due <= now.getTime()).slice(0, batchSize)
      due.forEach((r) => (r.due = until.getTime()))
      return due.map(({ id, attempts, message }) => ({ id, attempts, message }))
    },
    async dispatched(id) {
      row(id).status = 'dispatched'
    },
    async failed(id, attempts, _error, next) {
      Object.assign(row(id), { attempts, status: next ? 'pending' : 'dead', due: next?.getTime() ?? 0 })
    },
    async purge() {
      return 0
    },
  }
  const inbox: InboxStore = {
    async claim(consumer, eventId) {
      const key = `${consumer}|${eventId}`
      if (committed.inbox.has(key)) return false
      requireTransaction(uow).inbox.add(key)
      return true
    },
  }
  const row = (id: string) => committed.outbox.find((r) => r.id === id)!
  return { uow, outbox, inbox, committed, log: (entry: string) => requireTransaction(uow).log.push(entry) }
}
type Row = LeasedMessage & { status: string; due: number }

const OrderPlaced = defineEvent<{ orderId: string }>({ name: 'orders.order-placed' })

describe('unit of work', () => {
  it('commits what runs inside, joins an open run and keeps databases apart', async () => {
    const a = memoryDatabase()
    const b = memoryDatabase()
    expect(a.uow.transaction()).toBeUndefined()
    await a.uow.run(async () => {
      const tx = a.uow.transaction()
      await a.uow.run(async () => expect(a.uow.transaction()).toBe(tx))
      expect(b.uow.transaction()).toBeUndefined()
      await b.uow.run(async () => b.log('b'))
      a.log('a')
    })
    expect(a.committed.log).toEqual(['a'])
    expect(b.committed.log).toEqual(['b'])
  })

  it('rolls back when the work rejects', async () => {
    const db = memoryDatabase()
    await expect(db.uow.run(async () => (db.log('lost'), Promise.reject(new Error('no'))))).rejects.toThrow('no')
    expect(db.committed.log).toEqual([])
    expect(() => requireTransaction(db.uow)).toThrow(/unitOfWork.run/)
  })
})

describe('outbox', () => {
  it('writes events with the state change and the relay delivers them', async () => {
    const db = memoryDatabase()
    const broker = memoryTransport()
    const bus = createBus({ transport: outboxTransport({ transport: broker, outbox: db.outbox, unitOfWork: db.uow }), source: 'test/orders' })
    const received: string[] = []
    bus.subscribe(OrderPlaced, (data) => void received.push(data.orderId))
    await bus.start()

    await db.uow.run(async () => {
      db.log('order 1')
      await bus.publish(OrderPlaced, { orderId: '1' })
    })
    await expect(
      db.uow.run(async () => {
        await bus.publish(OrderPlaced, { orderId: 'rolled back' })
        throw new Error('rollback')
      }),
    ).rejects.toThrow()
    expect(received).toEqual([])
    expect(db.committed.outbox).toHaveLength(1)
    expect(db.committed.outbox[0]!.message).toMatchObject({ name: 'orders.order-placed', version: 1 })

    const relay = outboxRelay({ outbox: db.outbox, transport: broker })
    expect(await relay.drainOnce()).toBe(1)
    expect(received).toEqual(['1'])
    expect(await relay.drainOnce()).toBe(0)
  })

  it('retries failed deliveries with backoff and marks them dead after the last attempt', async () => {
    const db = memoryDatabase()
    const errors: unknown[] = []
    const broken: Transport = { keyedRouting: true, publish: () => Promise.reject(new Error('broker down')), start: async () => {}, close: async () => {} }
    const bus = createBus({ transport: outboxTransport({ transport: broken, outbox: db.outbox, unitOfWork: db.uow }), source: 'test/orders' })
    await bus.publish(OrderPlaced, { orderId: '1' })

    const relay = outboxRelay({ outbox: db.outbox, transport: broken, maxAttempts: 2, backoffMs: () => 0, onError: (e) => errors.push(e) })
    await relay.drainOnce()
    expect(db.committed.outbox[0]).toMatchObject({ attempts: 1, status: 'pending' })
    await relay.drainOnce()
    expect(db.committed.outbox[0]).toMatchObject({ attempts: 2, status: 'dead' })
    expect(errors).toHaveLength(2)
  })

  it('polls until stopped', async () => {
    const db = memoryDatabase()
    const delivered: OutgoingMessage[] = []
    const broker: Transport = { keyedRouting: true, publish: async (m) => void delivered.push(m), start: async () => {}, close: async () => {} }
    const bus = createBus({ transport: outboxTransport({ transport: broker, outbox: db.outbox, unitOfWork: db.uow }), source: 'test/orders' })
    const relay = outboxRelay({ outbox: db.outbox, transport: broker, pollingIntervalMs: 10 })
    relay.start()
    await bus.publish(OrderPlaced, { orderId: '1' })
    await expect.poll(() => delivered.length).toBe(1)
    await relay.stop()
  })
})

describe('inbox', () => {
  it('processes an event once per consumer and records nothing when the handler fails', async () => {
    const db = memoryDatabase()
    const transport = memoryTransport()
    const bus = createBus({ transport, source: 'test/orders', retries: 0 })
    const once = withInbox({ unitOfWork: db.uow, inbox: db.inbox, consumer: 'billing.charge' })
    let fail = true
    bus.subscribe(
      OrderPlaced,
      once(async (data) => {
        db.log(`charged ${data.orderId}`)
        if (fail) throw new Error('payment provider down')
      }),
    )
    await bus.start()
    await bus.publish(OrderPlaced, { orderId: '1' })
    expect(transport.deadLetters).toHaveLength(1)
    expect(db.committed.log).toEqual([])

    fail = false
    const redelivered = transport.deadLetters[0]!
    await transport.publish(redelivered)
    await transport.publish(redelivered)
    expect(db.committed.log).toEqual(['charged 1'])
  })
})
