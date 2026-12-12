import { memoryCache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/fastify'
import { correlationFields } from '@leonardopottmayer/tars-observability'
import Fastify from 'fastify'

export async function createApp() {
  const cache = memoryCache()
  // Fastify's own logger is pino: the mixin adds the correlation id to every line.
  const app = Fastify({ logger: { mixin: correlationFields } })
  await app.register(tarsContext)
  app.get('/hello', async (req) => {
    const correlationId = currentContext()?.correlationId
    const greeting = await cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
    req.log.info({ greeting }, 'said hello')
    return { correlationId, greeting }
  })
  return app
}
