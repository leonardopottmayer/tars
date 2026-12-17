import { type ErrorType, type HttpProblem, isErrorCode, TarsError, conflict } from '@leonardopottmayer/tars-core'
import { expect } from 'vitest'
import { z } from 'zod'
import { vectors } from '../../../test-support/conformance.js'
import { parse } from '../src/index.js'

/**
 * The routes every adapter test mounts, with the same behaviour:
 * - GET /typed/:type throws a TarsError of that type; GET /boom throws a plain Error
 * - POST /orders validates the body with Zod and answers 201
 * - GET /big answers a bigint; GET /plain answers { a: 1 } without the envelope
 * - under /env (with the envelope): GET /env/item → { a: 1 }, GET /env/none → 204, GET /env/fail throws a conflict
 */
export const handlers = {
  typed: (type: string) => {
    throw new TarsError(type as ErrorType)
  },
  boom: () => {
    throw new Error('connection string with a password')
  },
  order: async (body: unknown) => {
    await parse(z.object({ quantity: z.number().positive(), items: z.array(z.object({ sku: z.string() })) }), body)
    return { id: '1' }
  },
  big: () => ({ n: 2n ** 60n }),
  item: () => ({ a: 1 }),
  fail: () => {
    throw conflict('Orders.Busy')
  },
}

const statuses = vectors<{ cases: { type: ErrorType; status: number }[] }>('http-error-status').cases

/** The checks every adapter passes against a server at `base`. */
export async function checkAdapter(base: string) {
  const get = (path: string) => fetch(base + path)
  const problemOf = async (res: Response) => {
    expect(res.headers.get('content-type')).toMatch(/^application\/problem\+json/)
    return (await res.json()) as HttpProblem
  }

  // The spec's vectors: every error type answers its status, with a valid code.
  for (const { type, status } of statuses) {
    const res = await get(`/typed/${type}`)
    expect(res.status, type).toBe(status)
    const body = await problemOf(res)
    expect(body).toMatchObject({ type: 'about:blank', status, instance: `/typed/${type}` })
    expect(isErrorCode(body.code)).toBe(true)
  }

  const boom = await get('/boom')
  expect(await problemOf(boom)).toEqual({
    type: 'about:blank',
    title: 'Internal Server Error',
    status: 500,
    code: 'Tars.InternalServerError',
    detail: 'An unexpected error occurred.',
    instance: '/boom',
  })

  const invalid = await fetch(base + '/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ quantity: 0, items: [{ sku: 1 }] }),
  })
  expect(invalid.status).toBe(400)
  const invalidBody = await problemOf(invalid)
  expect(invalidBody.code).toBe('Tars.Validation')
  expect(invalidBody.errors?.map((e) => e.pointer)).toEqual(['#/quantity', '#/items/0/sku'])

  const created = await fetch(base + '/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ quantity: 2, items: [{ sku: 'a' }] }),
  })
  expect(created.status).toBe(201)
  expect(await created.json()).toEqual({ id: '1' })

  const malformed = await fetch(base + '/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"quantity":' })
  expect(malformed.status).toBe(400)
  expect((await problemOf(malformed)).code).toBe('Tars.Validation')

  const missing = await get('/nowhere')
  expect(missing.status).toBe(404)
  expect(await problemOf(missing)).toMatchObject({ code: 'Tars.NotFound', instance: '/nowhere' })

  expect(await (await get('/big')).json()).toEqual({ n: '1152921504606846976' })
  expect(await (await get('/plain')).json()).toEqual({ a: 1 })

  expect(await (await get('/env/item')).json()).toEqual({ success: true, data: { a: 1 } })
  const none = await get('/env/none')
  expect(none.status).toBe(200)
  expect(await none.json()).toEqual({ success: true, data: null })
  const fail = await get('/env/fail')
  expect(fail.status).toBe(409)
  expect(await problemOf(fail)).toMatchObject({ code: 'Orders.Busy' })
}
