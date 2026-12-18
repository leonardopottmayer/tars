import { memoryCache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/fastify'
import { correlationFields } from '@leonardopottmayer/tars-observability'
import { notFound } from '@leonardopottmayer/tars-core'
import { tarsHttp } from '@leonardopottmayer/tars-http/fastify'
import { realtimeHub } from '@leonardopottmayer/tars-realtime'
import { attachWebSocket, serverSentEvents } from '@leonardopottmayer/tars-realtime/node'
import { bearer, currentUser, requireUser } from '@leonardopottmayer/tars-user-context'
import { tarsUser } from '@leonardopottmayer/tars-user-context/fastify'
import Fastify from 'fastify'

// Server push (tars-realtime): an event stream and a WebSocket for the signed-in user. The token can come in the query
// string here, since a browser's WebSocket can't send headers.
export const hub = realtimeHub({ handlers: { 'chat.whoami': () => ({ user: currentUser()?.id }) } })

export async function createApp() {
  const cache = memoryCache()
  // Fastify's own logger is pino: the mixin adds the correlation id to every line.
  const app = Fastify({ logger: { mixin: correlationFields } })
  await app.register(tarsContext)
  await app.register(tarsHttp)
  await app.register(tarsUser, { authenticate: bearer({ issuer: process.env.AUTH_ISSUER ?? 'http://localhost:4000', audience: 'orders-api' }) })
  app.get('/me', async () => {
    const { id, clientId } = requireUser()
    return { id, clientId }
  })
  app.get('/hello', async (req) => {
    const correlationId = currentContext()?.correlationId
    const greeting = await cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
    req.log.info({ greeting }, 'said hello')
    return { correlationId, greeting }
  })
  app.get<{ Params: { id: string } }>('/orders/:id', async (req) => {
    const { id } = req.params
    throw notFound('Orders.NotFound', `Order ${id} not found.`)
  })
  const realtime = { hub, authenticate: bearer({ issuer: process.env.AUTH_ISSUER ?? 'http://localhost:4000', audience: 'orders-api' }), queryToken: true }
  const events = serverSentEvents(realtime)
  app.get('/events', (req, reply) => {
    reply.hijack()
    return events(req.raw, reply.raw)
  })
  const ws = attachWebSocket(app.server, '/ws', realtime)
  app.addHook('onClose', async () => ws.close())
  return app
}
