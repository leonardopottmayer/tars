import { it } from 'vitest'
import { expectCorrelated, helloRequest, observe } from '../../../test-support/otlp.js'

it('fastify: the server span and the log carry the correlation id and one trace id', async () => {
  const result = await observe(
    import.meta.dirname + '/..',
    'http,fastify,pino',
    `const { createApp } = await import('./.observe/app.mjs')
     const app = await createApp()
     await app.listen({ port: 0 })
     ${helloRequest('app.server.address().port', 'req-obs')}
     await app.close()`,
  )
  expectCorrelated(result, 'req-obs')
}, 30_000) // a new Node per test: slow on a cold start
