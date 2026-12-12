import { it } from 'vitest'
import { expectHello, expectProblems, httpCall, httpGet } from '../../../test-support/example.js'
import { createApp } from '../src/app.js'

it('nest: middleware, providers from descriptors, context and cache', async () => {
  const app = await createApp()
  await app.listen(0)
  try {
    const { port } = app.getHttpServer().address() as { port: number }
    await expectHello(httpCall(port))
    await expectProblems(httpGet(port))
  } finally {
    await app.close()
  }
})
