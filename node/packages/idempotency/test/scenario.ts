import { expect } from 'vitest'

/**
 * The routes every adapter test mounts, under the adapter's idempotency:
 * - POST /orders answers 201 { id } with Location /orders/1, counting its runs
 * - POST /slow runs only once `gate.release` is called (started tells it began), then answers like /orders
 * - POST /flaky answers 503 the first time, then 200
 * - POST /optional: like /orders, with the key optional
 */
export function routes() {
  let runs = 0
  let flaky = 0
  let started!: () => void
  let release!: () => void
  const gate = { started: new Promise<void>((r) => (started = r)), released: new Promise<void>((r) => (release = r)) }
  return {
    runs: () => runs,
    release: () => release(),
    order: () => ++runs && { id: runs },
    slow: async () => {
      runs++
      started()
      await gate.released
      return { id: runs }
    },
    flaky: () => ++flaky > 1,
    gate,
  }
}

export type Send = (path: string, init: { key?: string; body?: string }) => Promise<Response>
const code = async (response: Response) => ((await response.json()) as { code: string }).code

export async function checkAdapter(send: Send, app: ReturnType<typeof routes>) {
  const post = (path: string, key?: string, body = '{"q":1}') => send(path, { key, body })

  const first = post('/slow', 'k1')
  await app.gate.started
  const concurrent = await post('/slow', 'k1')
  expect([concurrent.status, await code(concurrent)]).toEqual([409, 'Tars.IdempotencyInProgress'])
  app.release()
  const answered = await first
  const retry = await post('/slow', 'k1')
  expect([answered.status, retry.status]).toEqual([201, 201])
  expect(retry.headers.get('idempotent-replayed')).toBe('true')
  expect(retry.headers.get('location')).toBe('/orders/1')
  expect(await retry.text()).toBe(await answered.text())

  expect((await post('/orders', 'k2')).status).toBe(201)
  const reused = await post('/orders', 'k2', '{"q":2}')
  expect([reused.status, await code(reused)]).toEqual([422, 'Tars.IdempotencyKeyReused'])

  expect((await post('/flaky', 'k3')).status).toBe(503)
  expect((await post('/flaky', 'k3')).status).toBe(200)

  const missing = await post('/orders')
  expect([missing.status, await code(missing)]).toEqual([400, 'Tars.IdempotencyKeyMissing'])
  const invalid = await post('/orders', '')
  expect([invalid.status, await code(invalid)]).toEqual([400, 'Tars.IdempotencyKeyInvalid'])
  expect((await post('/optional')).status).toBe(201)

  // /slow once, /orders for k2 and the optional call.
  expect(app.runs()).toBe(3)
}

export const viaHttp =
  (base: string): Send =>
  (path, { key, body }) =>
    fetch(base + path, { method: 'POST', body, headers: { 'content-type': 'application/json', ...(key === undefined ? {} : { 'idempotency-key': key }) } })
