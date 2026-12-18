import { it } from 'vitest'
import { expectEvents, expectHello, expectProblems, expectUser, expectWebSocket, httpCall, httpGet } from '../../../test-support/example.js'
import { startIssuer } from '../../../test-support/issuer.js'
import { createApp, hub } from '../src/app.js'

it('nest: middleware, providers from descriptors, context and cache', async () => {
  const issuer = await startIssuer()
  process.env.AUTH_ISSUER = issuer.issuer
  const app = await createApp()
  await app.listen(0)
  try {
    const { port } = app.getHttpServer().address() as { port: number }
    await expectHello(httpCall(port))
    await expectProblems(httpGet(port))
    await expectUser(httpGet(port), () => issuer.sign())
    await expectEvents((headers) => httpGet(port)('/events', headers), () => issuer.sign(), () => hub.publish({ user: 'user-1' }, 'orders.order-paid', { orderId: '42' }))
    await expectWebSocket(port, () => issuer.sign())
  } finally {
    issuer.close()
    await app.close()
  }
})
