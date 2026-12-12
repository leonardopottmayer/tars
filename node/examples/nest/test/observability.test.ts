import { it } from 'vitest'
import { expectCorrelated, helloRequest, observe } from '../../../test-support/otlp.js'

it('nest: the server span and the log carry the correlation id and one trace id', async () => {
  const result = await observe(
    import.meta.dirname + '/..',
    'http,express,nestjs,pino',
    `const { createApp } = await import('./.observe/app.mjs')
     const app = await createApp()
     await app.listen(0)
     ${helloRequest('app.getHttpServer().address().port', 'req-obs')}
     await app.close()`,
  )
  expectCorrelated(result, 'req-obs')
}, 30_000) // a new Node per test: slow on a cold start
