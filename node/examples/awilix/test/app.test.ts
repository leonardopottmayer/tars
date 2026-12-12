import type { AddressInfo } from 'node:net'
import { it } from 'vitest'
import { expectHello, expectProblems, httpCall, httpGet } from '../../../test-support/example.js'
import { createApp } from '../src/app.js'

it('awilix: descriptors resolve the cache, context flows through', async () => {
  const server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  try {
    const { port } = server.address() as AddressInfo
    await expectHello(httpCall(port))
    await expectProblems(httpGet(port), { unknownRoute: false })
  } finally {
    server.close()
  }
})
