import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { problemForStatus, PROBLEM_CONTENT_TYPE } from '@leonardopottmayer/tars-core'
import { it } from 'vitest'
import { json, withTarsHttp } from '../src/fetch.js'
import { checkAdapter, handlers } from './scenario.js'

// Route handlers as Next.js would have them, one per path.
const routes: Record<string, (req: Request) => Promise<Response>> = {
  'GET /boom': withTarsHttp(() => handlers.boom()),
  'POST /orders': withTarsHttp(async (req) => {
    // A malformed body is the handler's to report; the wrapper answers what it throws.
    const body = await req.json().catch(() => {
      throw Object.assign(new Error('malformed'), { status: 400 })
    })
    return json(await handlers.order(body), { status: 201 })
  }),
  'GET /big': withTarsHttp(() => json(handlers.big())),
  'GET /plain': withTarsHttp(() => json(handlers.item())),
  'GET /env/item': withTarsHttp(() => json(handlers.item()), { envelope: true }),
  'GET /env/none': withTarsHttp(() => new Response(null, { status: 204 }), { envelope: true }),
  'GET /env/fail': withTarsHttp(() => handlers.fail(), { envelope: true }),
}

it('fetch (Next.js route handlers)', async () => {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost')
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const request = new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined })
    const typed = url.pathname.match(/^\/typed\/(.+)$/)
    const route = typed ? withTarsHttp(() => handlers.typed(typed[1]!)) : routes[`${req.method} ${url.pathname}`]
    // No route: what Next.js's own 404 would be, in the Tars shape.
    const response = route
      ? await route(request)
      : new Response(JSON.stringify(problemForStatus(404, { instance: url.pathname })), { status: 404, headers: { 'content-type': PROBLEM_CONTENT_TYPE } })
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
  }).listen(0)
  await new Promise((r) => server.once('listening', r))
  try {
    await checkAdapter(`http://localhost:${(server.address() as AddressInfo).port}`)
  } finally {
    server.close()
  }
})
