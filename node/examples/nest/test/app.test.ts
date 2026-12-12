import { it } from 'vitest'
import { expectHello, httpCall } from '../../../test-support/example.js'
import { createApp } from '../src/app.js'

it('nest: middleware, providers from descriptors, context and cache', async () => {
  const app = await createApp()
  await app.listen(0)
  try {
    const { port } = app.getHttpServer().address() as { port: number }
    await expectHello(httpCall(port))
  } finally {
    await app.close()
  }
})
