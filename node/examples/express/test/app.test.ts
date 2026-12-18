import type { AddressInfo } from 'node:net'
import { it } from 'vitest'
import { expectEvents, expectHello, expectProblems, expectUser, expectWebSocket, httpCall, httpGet } from '../../../test-support/example.js'
import { startIssuer } from '../../../test-support/issuer.js'
import { attachRealtime, createApp, hub } from '../src/app.js'

it('express: context and cache', async () => {
  const issuer = await startIssuer()
  process.env.AUTH_ISSUER = issuer.issuer
  const server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  const ws = attachRealtime(server)
  try {
    const { port } = server.address() as AddressInfo
    await expectHello(httpCall(port))
    await expectProblems(httpGet(port), { unknownRoute: true })
    await expectUser(httpGet(port), () => issuer.sign())
    await expectEvents((headers) => httpGet(port)('/events', headers), () => issuer.sign(), () => hub.publish({ user: 'user-1' }, 'orders.order-paid', { orderId: '42' }))
    await expectWebSocket(port, () => issuer.sign())
  } finally {
    issuer.close()
    ws.close()
    server.close()
  }
})
