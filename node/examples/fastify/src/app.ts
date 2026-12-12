import { memoryCache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/fastify'
import { correlationFields } from '@leonardopottmayer/tars-observability'
import { notFound } from '@leonardopottmayer/tars-core'
import { tarsHttp } from '@leonardopottmayer/tars-http/fastify'
import Fastify from 'fastify'

export async function createApp() {
  const cache = memoryCache()
  // Fastify's own logger is pino: the mixin adds the correlation id to every line.
  const app = Fastify({ logger: { mixin: correlationFields } })
  await app.register(tarsContext)
  await app.register(tarsHttp)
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
  return app
}
