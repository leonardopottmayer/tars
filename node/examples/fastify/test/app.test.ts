import type { AddressInfo } from 'node:net'
import { it } from 'vitest'
import { expectHello, expectProblems, httpCall, httpGet } from '../../../test-support/example.js'
import { createApp } from '../src/app.js'

it('fastify: context and cache', async () => {
  const app = await createApp()
  await app.listen({ port: 0 })
  try {
    const { port } = app.server.address() as AddressInfo
    await expectHello(httpCall(port))
    await expectProblems(httpGet(port))
  } finally {
    await app.close()
  }
})
