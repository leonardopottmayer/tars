import { it } from 'vitest'
import { expectHello } from '../../../test-support/example.js'
import { GET } from '../app/hello/route.js'

// Next.js calls a route handler with a Request and sends the Response it returns; `next build` in CI checks the
// packages bundle.
it('next: route handler with context and cache', async () => {
  await expectHello((headers) => GET(new Request('http://localhost/hello', { headers })))
})
