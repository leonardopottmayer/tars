import type { AddressInfo } from 'node:net'
import { it } from 'vitest'
import { expectHello, expectProblems, expectUser, httpCall, httpGet } from '../../../test-support/example.js'
import { startIssuer } from '../../../test-support/issuer.js'
import { createApp } from '../src/app.js'

it('awilix: descriptors resolve the cache, context flows through', async () => {
  const issuer = await startIssuer()
  process.env.AUTH_ISSUER = issuer.issuer
  const server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  try {
    const { port } = server.address() as AddressInfo
    await expectHello(httpCall(port))
    await expectProblems(httpGet(port), { unknownRoute: false })
    await expectUser(httpGet(port), () => issuer.sign())
  } finally {
    issuer.close()
    server.close()
  }
})
