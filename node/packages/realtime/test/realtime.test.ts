import { describe, expect, it } from 'vitest'
import { createClient } from 'redis'
import { TarsError } from '@leonardopottmayer/tars-core'
import { vectors } from '../../../test-support/conformance.js'
import {
  fromBackplane,
  matches,
  memoryReplayStore,
  parseRequest,
  type RealtimeConnection,
  type RealtimeEnvelope,
  type RealtimeMessage,
  type RealtimeTarget,
  realtimeHub,
  redisBackplane,
  sseFrame,
  sseOpen,
  sseResetFrame,
  SSE_HEARTBEAT,
  timestampOf,
  toBackplane,
} from '../src/index.js'

type Conn = { id: string; tenant?: string; user?: string; groups: string[] }

const v = vectors<{
  sse: { open: string; heartbeat: string; messages: { message: RealtimeMessage; frame: string }[] }
  targets: { connections: Conn[]; cases: { target: RealtimeTarget; delivered: string[] }[] }
  replay: { kept: RealtimeEnvelope[]; connection: Conn; cases: { lastEventId: string; kept?: RealtimeEnvelope[]; sends?: string[]; reset?: string }[] }
  clientMessages: { handles: string[]; cases: { text: string; request?: unknown; fails?: string }[] }
  backplane: (RealtimeEnvelope & { text: string })[]
}>('realtime')

const fake = ({ id, tenant, user, groups }: Conn): RealtimeConnection => ({
  id,
  ...(tenant ? { tenant } : {}),
  ...(user ? { user } : {}),
  isInGroup: (g) => groups.includes(g),
  join: () => {},
  leave: () => {},
})

describe('conformance', () => {
  it('writes event stream frames', () => {
    expect(sseOpen(3000)).toBe(v.sse.open)
    expect(SSE_HEARTBEAT).toBe(v.sse.heartbeat)
    for (const { message, frame } of v.sse.messages) expect(sseFrame(message)).toBe(frame)
  })

  it('matches targets', () => {
    for (const { target, delivered } of v.targets.cases)
      expect(v.targets.connections.filter((c) => matches(target, fake(c))).map((c) => c.id), JSON.stringify(target)).toEqual(delivered)
  })

  it('replays what a reconnect missed, or resets', () => {
    for (const c of v.replay.cases) {
      const replay = memoryReplayStore()
      for (const e of c.kept ?? v.replay.kept) replay.add(e)
      const hub = realtimeHub({ replay })
      const result = hub.replay(fake(v.replay.connection), c.lastEventId)
      if (c.reset !== undefined) {
        expect(result.reset?.newestId ?? '').toBe(c.reset)
        expect(sseResetFrame(result.reset?.newestId, new Date())).toMatch(new RegExp(`^id: ${c.reset}\nevent: tars.reset\n`))
      } else expect(result.messages.map((m) => m.id)).toEqual(c.sends)
    }
  })

  it('reads client messages', async () => {
    const handlers = Object.fromEntries(v.clientMessages.handles.map((t) => [t, () => null]))
    const hub = realtimeHub({ handlers })
    for (const c of v.clientMessages.cases) {
      const parsed = parseRequest(c.text)
      if (c.request) expect(parsed, c.text).toEqual(c.request)
      if (c.fails) {
        const reply = JSON.parse((await hub.handle(c.text, fake({ id: 'c', groups: [] })))!)
        expect(reply.error.code, c.text).toBe(c.fails)
      }
    }
  })

  it('writes and reads backplane messages', () => {
    for (const { target, message, text } of v.backplane) {
      expect(toBackplane({ target, message })).toBe(text)
      expect(fromBackplane(text)).toEqual({ target, message })
    }
  })
})

describe('hub', () => {
  it('delivers a published message to the connections it targets', async () => {
    const hub = realtimeHub()
    const got: Record<string, string[]> = { a: [], b: [] }
    const a = hub.connect({ tenant: 'acme', user: '1', send: (m) => got.a!.push(m.type) })
    hub.connect({ tenant: 'acme', user: '2', send: (m) => got.b!.push(m.type) })
    a.join('room')
    await hub.publish({ group: 'room' }, 'chat.message-sent', { text: 'hi' })
    await hub.publish({ tenant: 'acme' }, 'orders.order-paid', null)
    a.close()
    await hub.publish({}, 'orders.order-paid', null)
    expect(got).toEqual({ a: ['chat.message-sent', 'orders.order-paid'], b: ['orders.order-paid', 'orders.order-paid'] })
  })

  it('refuses invalid names and versions', async () => {
    const hub = realtimeHub()
    await expect(hub.publish({}, 'Orders.Paid', null)).rejects.toThrow()
    await expect(hub.publish({}, 'orders.paid', null, { version: 0 })).rejects.toThrow()
    expect(() => realtimeHub({ handlers: { 'tars.anything': () => null } })).toThrow()
    expect(() => realtimeHub({ handlers: { chat: () => null } })).toThrow()
  })

  it('acks a handled request and answers a thrown error as Problem Details', async () => {
    const hub = realtimeHub({
      handlers: {
        'chat.send': (r) => ({ echo: r.data }),
        'chat.fail': () => {
          throw new TarsError('not-found', { code: 'Chat.RoomNotFound', detail: 'No room.' })
        },
      },
    })
    const c = hub.connect({ send: () => {} })
    expect(JSON.parse((await hub.handle('{"type":"chat.send","id":"1","data":2}', c))!)).toEqual({ type: 'tars.ack', replyTo: '1', data: { echo: 2 } })
    expect(await hub.handle('{"type":"chat.send"}', c)).toBeUndefined()
    expect(JSON.parse((await hub.handle('{"type":"chat.fail","id":"2"}', c))!)).toEqual({
      type: 'tars.error',
      replyTo: '2',
      error: { type: 'about:blank', title: 'Not Found', status: 404, code: 'Chat.RoomNotFound', detail: 'No room.' },
    })
  })

  it('keeps messages up to its capacity and window', () => {
    let now = 0
    const store = memoryReplayStore({ capacity: 2, windowMs: 1000, now: () => now })
    const add = (id: string) => store.add({ target: {}, message: { id, type: 'a.b', version: 1, timestamp: timestampOf(new Date(0)), data: null } })
    add('1')
    add('2')
    add('3')
    expect(store.after('1').found).toBe(false)
    expect(store.after('2').messages.map((e) => e.message.id)).toEqual(['3'])
    now = 1001
    expect(store.after('2')).toEqual({ found: false, messages: [], newestId: undefined })
  })

  it('writes timestamps without a zero fraction', () => {
    expect(timestampOf(new Date('2026-12-17T13:05:00.000Z'))).toBe('2026-12-17T13:05:00Z')
    expect(timestampOf(new Date('2026-12-17T13:05:00.120Z'))).toBe('2026-12-17T13:05:00.120Z')
  })
})

// Runs against a real Redis when REDIS_URL is set (CI starts one).
describe.skipIf(!process.env.REDIS_URL)('redis backplane', () => {
  it('delivers a message published on one instance to the connections of another', async () => {
    const clients = await Promise.all([1, 2, 3, 4].map(() => createClient({ url: process.env.REDIS_URL }).connect()))
    const [pub1, sub1, pub2, sub2] = clients as [typeof clients[0], typeof clients[0], typeof clients[0], typeof clients[0]]
    const channel = `tars:realtime:test:${Date.now()}`
    const one = realtimeHub({ backplane: redisBackplane({ publisher: pub1, subscriber: sub1, channel }) })
    const two = realtimeHub({ backplane: redisBackplane({ publisher: pub2, subscriber: sub2, channel }) })
    await two.publish({ connection: 'none' }, 'test.ready', null) // two is subscribed
    const received = new Promise<RealtimeMessage>((resolve) => two.connect({ user: '42', send: resolve }))
    const sent = await one.publish({ user: '42' }, 'orders.order-paid', { orderId: '1' })
    expect(await received).toEqual(sent)
    await Promise.all(clients.map((c) => c.quit()))
  })
})
