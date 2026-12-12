import { memoryCache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/node'
import { correlationFields } from '@leonardopottmayer/tars-observability'
import { notFound } from '@leonardopottmayer/tars-core'
import { tarsErrors, tarsNotFound } from '@leonardopottmayer/tars-http/express'
import express from 'express'
import { pino, type Logger } from 'pino'

export function createApp(log: Logger = pino({ mixin: correlationFields })) {
  const cache = memoryCache()
  const app = express()
  app.use(tarsContext())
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
  app.use(tarsNotFound())
  app.use(tarsErrors())
  return app
}
