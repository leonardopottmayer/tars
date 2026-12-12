import { memoryCache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/fastify'
import Fastify from 'fastify'

export async function createApp() {
  const cache = memoryCache()
  const app = Fastify()
  await app.register(tarsContext)
  app.get('/hello', async () => {
    const correlationId = currentContext()?.correlationId
    const greeting = await cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
    return { correlationId, greeting }
  })
  return app
}
