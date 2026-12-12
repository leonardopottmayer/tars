import type { AddressInfo } from 'node:net'
import { it } from 'vitest'
import { expectHello, httpCall } from '../../../test-support/example.js'
import { createApp } from '../src/app.js'

it('awilix: descriptors resolve the cache, context flows through', async () => {
  const server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  try {
    await expectHello(httpCall((server.address() as AddressInfo).port))
  } finally {
    server.close()
  }
})
