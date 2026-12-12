import { memoryCache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/node'
import express from 'express'

export function createApp() {
  const cache = memoryCache()
  const app = express()
  app.use(tarsContext())
  app.get('/hello', async (_req, res) => {
    const correlationId = currentContext()?.correlationId
    const greeting = await cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
    res.json({ correlationId, greeting })
  })
  return app
}
