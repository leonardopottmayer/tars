import { memoryCache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { withTarsContext } from '@leonardopottmayer/tars-context/fetch'

const cache = memoryCache()

export const dynamic = 'force-dynamic'

export const GET = withTarsContext(async () => {
  const correlationId = currentContext()?.correlationId
  const greeting = await cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
  return Response.json({ correlationId, greeting })
})
