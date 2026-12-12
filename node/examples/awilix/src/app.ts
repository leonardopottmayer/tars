import { createServer, type ServerResponse } from 'node:http'
import { CACHE, memoryCacheDescriptors, type Cache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/node'
import { notFound, PROBLEM_CONTENT_TYPE } from '@leonardopottmayer/tars-core'
import { registerDescriptors } from '@leonardopottmayer/tars-di/awilix'
import { problemForError } from '@leonardopottmayer/tars-http'
import { correlationFields } from '@leonardopottmayer/tars-observability'
import { createContainer } from 'awilix'
import { pino } from 'pino'

const log = pino({ mixin: correlationFields })

export function createApp() {
  const container = registerDescriptors(createContainer({ strict: true }), memoryCacheDescriptors())
  const context = tarsContext()

  async function handle(path: string, res: ServerResponse) {
    const order = path.match(/^\/orders\/([^/]+)$/)
    if (order) throw notFound('Orders.NotFound', `Order ${order[1]} not found.`)

    const scope = container.createScope()
    const cache = scope.resolve<Cache>(CACHE.name)
    const correlationId = currentContext()?.correlationId
    const greeting = await cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
    log.info({ greeting }, 'said hello')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ correlationId, greeting }))
    await scope.dispose()
  }

  return createServer((req, res) =>
    context(req, res, async () => {
      const path = (req.url ?? '/').split('?')[0]!
      // No framework: what the handler throws is answered with problemForError.
      try {
        await handle(path, res)
      } catch (error) {
        const body = problemForError(error, path)
        res.writeHead(body.status, { 'content-type': PROBLEM_CONTENT_TYPE }).end(JSON.stringify(body))
      }
    }),
  )
}
