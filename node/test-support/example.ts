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
