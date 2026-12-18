import { it } from 'vitest'
import { expectEvents, expectHello, expectProblems, expectUser } from '../../../test-support/example.js'
import { startIssuer } from '../../../test-support/issuer.js'
import { GET } from '../app/hello/route.js'

// Next.js calls a route handler with a Request and sends the Response it returns; `next build` in CI checks the
// packages bundle.
it('next: route handler with context and cache', async () => {
  await expectHello((headers) => GET(new Request('http://localhost/hello', { headers })))
})

it('next: an error thrown in a route handler is answered as Problem Details', async () => {
  const { GET: order } = await import('../app/orders/[id]/route.js')
  // Next.js's own 404 for a route that doesn't exist is its HTML page, not Problem Details.
  await expectProblems((path) => order(new Request(`http://localhost${path}`), { params: Promise.resolve({ id: path.split('/').pop()! }) }), {
    unknownRoute: false,
  })
})

it('next: the current user from a verified token', async () => {
  const issuer = await startIssuer()
  process.env.AUTH_ISSUER = issuer.issuer
  try {
    const { GET: me } = await import('../app/me/route.js')
    await expectUser((path, headers) => me(new Request(`http://localhost${path}`, { headers })), () => issuer.sign())
  } finally {
    issuer.close()
  }
})

it('next: an event stream for the signed-in user', async () => {
  const issuer = await startIssuer()
  process.env.AUTH_ISSUER = issuer.issuer
  try {
    const { GET: events } = await import('../app/events/route.js')
    const { hub } = await import('../realtime.js')
    await expectEvents((headers) => events(new Request('http://localhost/events', { headers })), () => issuer.sign(), () => hub.publish({ user: 'user-1' }, 'orders.order-paid', { orderId: '42' }))
  } finally {
    issuer.close()
  }
})
