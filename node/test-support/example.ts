import { expect } from 'vitest'

/** What every example answers on GET /hello: the request's correlation id, and a value that went through the cache. */
export async function expectHello(call: (headers: Record<string, string>) => Promise<Response>): Promise<void> {
  const first = await call({ 'X-Correlation-ID': 'req-1' })
  expect(first.status).toBe(200)
  expect(first.headers.get('x-correlation-id')).toBe('req-1')
  expect(await first.json()).toEqual({ correlationId: 'req-1', greeting: 'hello from req-1' })

  // The greeting was cached by the first request; the context is this request's.
  const second = await call({ 'X-Correlation-ID': 'req-2' })
  expect(second.headers.get('x-correlation-id')).toBe('req-2')
  expect(await second.json()).toEqual({ correlationId: 'req-2', greeting: 'hello from req-1' })
}

/** Calls a server listening on `port`. */
export const httpCall = (port: number) => (headers: Record<string, string>) => fetch(`http://localhost:${port}/hello`, { headers })

/** GETs `path` on a server listening on `port`. */
export const httpGet = (port: number) => (path: string) => fetch(`http://localhost:${port}${path}`)

/**
 * What every example answers for errors (tars-http): an order that doesn't exist is a 404 Problem Details with the
 * application's code, and (unless `unknownRoute` is false) a route that doesn't exist is a 404 with `Tars.NotFound`.
 */
export async function expectProblems(get: (path: string) => Promise<Response>, { unknownRoute = true } = {}): Promise<void> {
  const order = await get('/orders/42')
  expect(order.status).toBe(404)
  expect(order.headers.get('content-type')).toMatch(/^application\/problem\+json/)
  expect(await order.json()).toEqual({
    type: 'about:blank',
    title: 'Not Found',
    status: 404,
    code: 'Orders.NotFound',
    detail: 'Order 42 not found.',
    instance: '/orders/42',
  })
  if (!unknownRoute) return
  const route = await get('/nowhere')
  expect(route.status).toBe(404)
  expect(await route.json()).toMatchObject({ code: 'Tars.NotFound', instance: '/nowhere' })
}
