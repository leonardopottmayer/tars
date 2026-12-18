import { memoryCache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/node'
import { correlationFields } from '@leonardopottmayer/tars-observability'
import { notFound } from '@leonardopottmayer/tars-core'
import { tarsErrors, tarsNotFound } from '@leonardopottmayer/tars-http/express'
import { realtimeHub } from '@leonardopottmayer/tars-realtime'
import { attachWebSocket, serverSentEvents } from '@leonardopottmayer/tars-realtime/node'
import { bearer, currentUser, requireUser } from '@leonardopottmayer/tars-user-context'
import { tarsUser } from '@leonardopottmayer/tars-user-context/node'
import express from 'express'
import type { Server } from 'node:http'
import { pino, type Logger } from 'pino'

// Server push (tars-realtime): an event stream and a WebSocket for the signed-in user. The token can come in the query
// string here, since a browser's WebSocket can't send headers.
export const hub = realtimeHub({ handlers: { 'chat.whoami': () => ({ user: currentUser()?.id }) } })

const realtime = () => ({ hub, authenticate: bearer({ issuer: process.env.AUTH_ISSUER ?? 'http://localhost:4000', audience: 'orders-api' }), queryToken: true })

/** Serves the WebSocket endpoint on the server `createApp().listen()` returns. */
export const attachRealtime = (server: Server) => attachWebSocket(server, '/ws', realtime())

export function createApp(log: Logger = pino({ mixin: correlationFields })) {
  const cache = memoryCache()
  const app = express()
  app.use(tarsContext())
  app.use(tarsUser(bearer({ issuer: process.env.AUTH_ISSUER ?? 'http://localhost:4000', audience: 'orders-api' })))
  app.get('/hello', async (_req, res) => {
    const correlationId = currentContext()?.correlationId
    const greeting = await cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
    log.info({ greeting }, 'said hello')
    res.json({ correlationId, greeting })
  })
  app.get('/orders/:id', (req) => {
    const { id } = req.params
    throw notFound('Orders.NotFound', `Order ${id} not found.`)
  })
  app.get('/me', (_req, res) => {
    const { id, clientId } = requireUser()
    res.json({ id, clientId })
  })
  app.get('/events', serverSentEvents(realtime()))
  app.use(tarsNotFound())
  app.use(tarsErrors())
  return app
}
