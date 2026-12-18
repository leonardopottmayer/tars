import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { TarsError } from '@leonardopottmayer/tars-core'
import { currentContext } from '@leonardopottmayer/tars-context'
import { claimSource, currentTenant, headerSource } from '@leonardopottmayer/tars-multitenancy'
import { bearer, currentUser } from '@leonardopottmayer/tars-user-context'
import { AUDIENCE, startIssuer } from '../../../test-support/issuer.js'
import { realtimeHub } from '../src/index.js'
import { serverSentEvents as fetchEvents } from '../src/fetch.js'
import { attachWebSocket, type RealtimeEndpointOptions, serverSentEvents } from '../src/node.js'

let issuer: Awaited<ReturnType<typeof startIssuer>>
let server: Server
let base: string
let ws: { close(): void }
const hub = realtimeHub({
  handlers: {
    'chat.whoami': () => ({ user: currentUser()?.id, tenant: currentTenant()?.key, correlationId: currentContext()?.correlationId }),
    'chat.fail': () => {
      throw new TarsError('not-found', { code: 'Chat.RoomNotFound', detail: 'No room.' })
    },
  },
})
let options: RealtimeEndpointOptions<unknown>

beforeAll(async () => {
  issuer = await startIssuer()
  options = {
    hub,
    authenticate: bearer({ issuer: issuer.issuer, audience: AUDIENCE }),
    tenants: { sources: [headerSource(), claimSource()] },
    queryToken: true,
    onConnect: (connection) => {
      connection.join('lobby')
      if (currentUser()?.id === 'banned') throw new TarsError('forbidden', { code: 'Chat.Banned' })
    },
  }
  const events = serverSentEvents(options)
  server = createServer((req, res) => void events(req, res)).listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`
  ws = attachWebSocket(server, '/ws', options)
})

afterAll(() => {
  ws.close()
  server.close()
  issuer.close()
})

const token = (claims: Record<string, unknown> = {}) => issuer.sign(claims)

/** Reads an event stream until `until` holds for what arrived. */
async function readUntil(response: Response, until: (text: string) => boolean): Promise<string> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (!until(text)) {
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  await reader.cancel()
  return text
}

const events = async (headers: Record<string, string>) => {
  const response = await fetch(`http://${base}/events`, { headers })
  return response
}

const open = (url: string, protocols?: string[], headers?: Record<string, string>) =>
  new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(url, protocols, { headers })
    socket.once('open', () => resolve(socket))
    socket.once('unexpected-response', (_req, res) => reject(new Error(String(res.statusCode))))
  })

const next = (socket: WebSocket) => new Promise<unknown>((resolve) => socket.once('message', (data) => resolve(JSON.parse(data.toString()))))
const closed = (socket: WebSocket) => new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)))

describe('server-sent events', () => {
  it('refuses a connection without a user', async () => {
    const response = await events({})
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'Tars.Unauthorized', instance: '/events' })
  })

  it('refuses what onConnect refuses', async () => {
    const response = await events({ authorization: `Bearer ${await token({ sub: 'banned' })}` })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'Chat.Banned' })
  })

  it('refuses tenant sources that disagree', async () => {
    const response = await events({ authorization: `Bearer ${await token({ tenant_key: 'acme' })}`, 'x-tenant-key': 'globex' })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'Tars.TenantMismatch' })
  })

  it('streams the messages the connection matches', async () => {
    const response = await events({ authorization: `Bearer ${await token({ sub: 'u1', tenant_key: 'acme' })}` })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    await hub.publish({ user: 'someone-else' }, 'orders.order-paid', { orderId: '0' })
    const sent = await hub.publish({ tenant: 'acme', group: 'lobby' }, 'orders.order-paid', { orderId: '1' }, { id: 'sse-1' })
    const text = await readUntil(response, (t) => t.includes('sse-1'))
    expect(text).toBe(`retry: 3000\n\nid: sse-1\nevent: orders.order-paid\ndata: ${JSON.stringify(sent)}\n\n`)
  })

  it('replays what a reconnect missed, then resets for an id it did not keep', async () => {
    const auth = `Bearer ${await token({ sub: 'u2' })}`
    await hub.publish({ user: 'u2' }, 'orders.order-paid', null, { id: 'r-1' })
    await hub.publish({ user: 'u2' }, 'orders.order-paid', null, { id: 'r-2' })
    const replay = await readUntil(await events({ authorization: auth, 'last-event-id': 'r-1' }), (t) => t.includes('r-2'))
    expect(replay).toMatch(/^retry: 3000\n\nid: r-2\n/)
    const reset = await readUntil(await events({ authorization: auth, 'last-event-id': 'unknown' }), (t) => t.includes('tars.reset'))
    expect(reset).toContain('id: r-2\nevent: tars.reset\n')
  })

  it('ends the stream when the token expires', async () => {
    const response = await events({ authorization: `Bearer ${await token({ exp: Math.floor(Date.now() / 1000) + 1 })}` })
    expect(await readUntil(response, () => false)).toBe('retry: 3000\n\n')
  })

  it('serves the Fetch API (Next.js)', async () => {
    const handler = fetchEvents({ hub, allowAnonymous: true })
    const response = await handler(new Request('http://localhost/events'))
    expect(response.status).toBe(200)
    await hub.publish({}, 'orders.order-paid', null, { id: 'f-1' })
    expect(await readUntil(response, (t) => t.includes('f-1'))).toMatch(/^retry: 3000\n\nid: f-1\n/)
  })

  it('sends a heartbeat after a quiet period', async () => {
    const quiet = realtimeHub({ heartbeatMs: 50 })
    const response = await fetchEvents({ hub: quiet, allowAnonymous: true })(new Request('http://localhost/events'))
    expect(await readUntil(response, (t) => t.includes(': ping'))).toBe('retry: 3000\n\n: ping\n\n')
  })
})

describe('websocket', () => {
  it('pushes messages and answers requests with the connection user, tenant and correlation id', async () => {
    const socket = await open(`ws://${base}/ws`, ['tars.v1'], { authorization: `Bearer ${await token({ sub: 'w1', tenant_key: 'acme' })}`, 'x-correlation-id': 'corr-1' })
    expect(socket.protocol).toBe('tars.v1')
    const pushed = next(socket)
    const sent = await hub.publish({ user: 'w1' }, 'orders.order-paid', { orderId: '1' })
    expect(await pushed).toEqual(sent)

    const reply = next(socket)
    socket.send(JSON.stringify({ type: 'chat.whoami', id: 'c-1' }))
    expect(await reply).toEqual({ type: 'tars.ack', replyTo: 'c-1', data: { user: 'w1', tenant: 'acme', correlationId: 'corr-1' } })

    const error = next(socket)
    socket.send(JSON.stringify({ type: 'chat.fail', id: 'c-2' }))
    expect(await error).toEqual({ type: 'tars.error', replyTo: 'c-2', error: { type: 'about:blank', title: 'Not Found', status: 404, code: 'Chat.RoomNotFound', detail: 'No room.' } })

    const unknown = next(socket)
    socket.send('{"type":"chat.nothing"}')
    expect(await unknown).toMatchObject({ type: 'tars.error', error: { code: 'Tars.Realtime.UnknownMessage' } })
    socket.close()
  })

  it('reads the token from the query string when the endpoint allows it', async () => {
    const socket = await open(`ws://${base}/ws?access_token=${await token({ sub: 'q1' })}`)
    const reply = next(socket)
    socket.send('{"type":"chat.whoami","id":"1"}')
    expect(await reply).toMatchObject({ data: { user: 'q1' } })
    socket.close()
  })

  it('refuses a connection without a user, and another subprotocol', async () => {
    await expect(open(`ws://${base}/ws`)).rejects.toThrow('401')
    await expect(open(`ws://${base}/ws`, ['graphql-ws'], { authorization: `Bearer ${await token()}` })).rejects.toThrow('400')
  })

  it('closes on a binary frame (1003) and when the token expires (4401)', async () => {
    const binary = await open(`ws://${base}/ws`, undefined, { authorization: `Bearer ${await token()}` })
    const code = closed(binary)
    binary.send(Buffer.from([1, 2, 3]))
    expect(await code).toBe(1003)

    const expiring = await open(`ws://${base}/ws`, undefined, { authorization: `Bearer ${await token({ exp: Math.floor(Date.now() / 1000) + 1 })}` })
    expect(await closed(expiring)).toBe(4401)
  })

  it('closes a message over the size limit (1009)', async () => {
    const socket = await open(`ws://${base}/ws`, undefined, { authorization: `Bearer ${await token()}` })
    const code = closed(socket)
    socket.send('x'.repeat(64 * 1024 + 1))
    expect(await code).toBe(1009)
  })

  it('closes a connection that fell too far behind (1013)', async () => {
    const slow = realtimeHub({ maxBufferedBytes: 64 * 1024 })
    const slowServer = createServer().listen(0)
    await new Promise((r) => slowServer.once('listening', r))
    const slowWs = attachWebSocket(slowServer, '/ws', { ...options, hub: slow })
    try {
      const socket = await open(`ws://127.0.0.1:${(slowServer.address() as AddressInfo).port}/ws`, undefined, { authorization: `Bearer ${await token({ sub: 's1' })}` })
      const code = closed(socket)
      // A client that stops reading: what the server writes piles up until it passes the limit.
      socket.pause()
      for (let i = 0; i < 64; i++) await slow.publish({ user: 's1' }, 'chat.message-sent', { text: 'x'.repeat(256 * 1024) })
      socket.resume()
      expect(await code).toBe(1013)
    } finally {
      slowWs.close()
      slowServer.close()
    }
  })
})
