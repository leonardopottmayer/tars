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
export const httpGet = (port: number) => (path: string, headers?: Record<string, string>) => fetch(`http://localhost:${port}${path}`, { headers })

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

/**
 * What every example answers on GET /me (tars-user-context): the user of a valid token, a 401 Problem Details without
 * one (`requireUser`), and a 401 with `WWW-Authenticate` for a refused token.
 */
export async function expectUser(get: (path: string, headers?: Record<string, string>) => Promise<Response>, sign: () => Promise<string>) {
  const ok = await get('/me', { authorization: `Bearer ${await sign()}` })
  expect(await ok.json()).toEqual({ id: 'user-1', clientId: 'orders-web' })

  const anonymous = await get('/me')
  expect(anonymous.status).toBe(401)
  expect(await anonymous.json()).toMatchObject({ code: 'Tars.Unauthorized', instance: '/me' })

  const refused = await get('/me', { authorization: 'Bearer not-a-token' })
  expect(refused.status).toBe(401)
  expect(refused.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"')
}
