import type { AddressInfo } from 'node:net'
import { it } from 'vitest'
import { expectHello, expectProblems, expectUser, httpCall, httpGet } from '../../../test-support/example.js'
import { startIssuer } from '../../../test-support/issuer.js'
import { createApp } from '../src/app.js'

it('fastify: context and cache', async () => {
  const issuer = await startIssuer()
  process.env.AUTH_ISSUER = issuer.issuer
  const app = await createApp()
  await app.listen({ port: 0 })
  try {
    const { port } = app.server.address() as AddressInfo
    await expectHello(httpCall(port))
    await expectProblems(httpGet(port))
    await expectUser(httpGet(port), () => issuer.sign())
  } finally {
    issuer.close()
    await app.close()
  }
})
