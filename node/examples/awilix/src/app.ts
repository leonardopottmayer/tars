import { createServer } from 'node:http'
import { CACHE, memoryCacheDescriptors, type Cache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/node'
import { registerDescriptors } from '@leonardopottmayer/tars-di/awilix'
import { createContainer } from 'awilix'

export function createApp() {
  const container = registerDescriptors(createContainer({ strict: true }), memoryCacheDescriptors())
  const context = tarsContext()
  return createServer((req, res) =>
    context(req, res, async () => {
      const scope = container.createScope()
      const cache = scope.resolve<Cache>(CACHE.name)
      const correlationId = currentContext()?.correlationId
      const greeting = await cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ correlationId, greeting }))
      await scope.dispose()
    }),
  )
}
