import type { AddressInfo } from 'node:net'
import { it } from 'vitest'
import { expectHello, httpCall } from '../../../test-support/example.js'
import { createApp } from '../src/app.js'

it('fastify: context and cache', async () => {
  const app = await createApp()
  await app.listen({ port: 0 })
  try {
    await expectHello(httpCall((app.server.address() as AddressInfo).port))
  } finally {
    await app.close()
  }
})
