import { it } from 'vitest'
import { expectHello, expectProblems } from '../../../test-support/example.js'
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
