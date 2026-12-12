import { it } from 'vitest'
import { expectCorrelated, helloRequest, observe } from '../../../test-support/otlp.js'

it('express: the server span and the log carry the correlation id and one trace id', async () => {
  const result = await observe(
    import.meta.dirname + '/..',
    'http,express,pino',
    `const { createApp } = await import('./.observe/app.mjs')
     const server = createApp().listen(0, async () => {
       ${helloRequest('server.address().port', 'req-obs')}
       server.close()
     })`,
  )
  expectCorrelated(result, 'req-obs')
}, 30_000) // a new Node per test: slow on a cold start
