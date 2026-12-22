import { type IncomingMessage, type Server, type ServerResponse, STATUS_CODES } from 'node:http'
import type { Duplex } from 'node:stream'
import { type WebSocket, WebSocketServer } from 'ws'
import { type RealtimeMessage, SUBPROTOCOL, toJson } from './wire.js'
import { admit, type Admitted, type EndpointRequest, expiry, openEventStream, type RealtimeEndpointOptions, type Refusal } from './serve.js'

export type { RealtimeEndpointOptions } from './serve.js'

const SSE_HEADERS = { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' }

const endpointRequest = (req: IncomingMessage): EndpointRequest => ({
  header: (name) => {
    const value = req.headers[name.toLowerCase()]
    return Array.isArray(value) ? value[0] : value
  },
  host: req.headers.host,
  url: req.url ?? '/',
})

/**
 * A Server-Sent Events endpoint (spec/realtime.md) in the `(req, res)` shape: Express (`app.get('/events', handler)`),
 * a NestJS controller (`@Get('events') events(@Req() req, @Res() res) { return handler(req, res) }`), `node:http`, and
 * Fastify (`reply.hijack(); return handler(request.raw, reply.raw)`).
 */
export function serverSentEvents(options: RealtimeEndpointOptions<IncomingMessage>) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const opened = await openEventStream(options, endpointRequest(req), req)
    if ('status' in opened) return void res.writeHead(opened.status, opened.headers).end(opened.body)

    res.writeHead(200, SSE_HEADERS)
    const stop = opened.start({
      write: (text) => {
        res.write(text)
        return res.writableLength <= options.hub.options.maxBufferedBytes
      },
      end: () => res.end(),
    })

    res.on('close', stop)
  }
}

const refuseUpgrade = (socket: Duplex, { status, headers, body }: Refusal) =>
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n` +
      Object.entries({ ...headers, 'content-length': String(Buffer.byteLength(body)), connection: 'close' })
        .map(([k, v]) => `${k}: ${v}\r\n`)
        .join('') +
      `\r\n${body}`,
  )

/**
 * Serves WebSocket connections (spec/realtime.md) on `path` of `server`: an Express or `node:http` server, Fastify's
 * `app.server`, NestJS's `app.getHttpServer()`. Upgrades to other paths are left to other listeners. `close()` ends
 * every connection with `1001`.
 */
export function attachWebSocket(server: Server, path: string, options: RealtimeEndpointOptions<IncomingMessage>): { close(): void } {
  const { hub } = options
  const sockets = new WebSocketServer({ noServer: true, maxPayload: hub.options.maxMessageBytes, handleProtocols: () => SUBPROTOCOL })

  const onUpgrade = async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== path) return

    const offered = req.headers['sec-websocket-protocol']
    if (offered && !offered.split(',').some((p) => p.trim() === SUBPROTOCOL))
      return refuseUpgrade(socket, { status: 400, headers: { 'content-type': 'application/problem+json' }, body: JSON.stringify({ type: 'about:blank', title: 'Bad Request', status: 400, code: 'Tars.HttpError', detail: `The subprotocol must be ${SUBPROTOCOL}.`, instance: path }) })

    const pending: RealtimeMessage[] = []
    let send: ((m: RealtimeMessage) => void) | undefined
    const admitted = await admit(options, endpointRequest(req), req, (m) => (send ? send(m) : pending.push(m)))
    if ('status' in admitted) return refuseUpgrade(socket, admitted)

    sockets.handleUpgrade(req, socket, head, (ws) => serve(ws, admitted))

    function serve(ws: WebSocket, { connection, within, user }: Admitted) {
      send = (m) => {
        if (ws.readyState !== ws.OPEN) return
        ws.send(toJson(m))
        if (ws.bufferedAmount > hub.options.maxBufferedBytes) ws.close(1013)
      }

      for (const m of pending) send(m)
      const cancelExpiry = expiry(user, () => ws.close(4401))
      // A peer that doesn't answer two pings is closed.
      let unanswered = 0
      ws.on('pong', () => (unanswered = 0))
      const ping = setInterval(() => (++unanswered > 2 ? ws.terminate() : ws.ping()), hub.options.heartbeatMs)

      ws.on('message', (data, binary) => {
        if (binary) return ws.close(1003)
        void within(() => hub.handle(data.toString(), connection)).then((reply) => reply && ws.readyState === ws.OPEN && ws.send(reply))
      })

      // A protocol error (a message over the size limit) closes the socket with its code; without a listener it would crash.
      ws.on('error', () => {})
      ws.on('close', () => {
        clearInterval(ping)
        cancelExpiry()
        connection.close()
      })
    }
  }

  const listener = (req: IncomingMessage, socket: Duplex, head: Buffer) => void onUpgrade(req, socket, head)
  server.on('upgrade', listener)

  return {
    close() {
      server.off('upgrade', listener)
      for (const ws of sockets.clients) ws.close(1001)
      sockets.close()
    },
  }
}
