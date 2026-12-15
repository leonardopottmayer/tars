import { describe, expect, it } from 'vitest'
import { businessError, notFound, pointerFor, problem, problemFor, problemForStatus, TarsErrorCodes, validationError } from '../src/index.js'

it('fills type and title and leaves out empty members', () => {
  expect(problem({ status: 404, code: TarsErrorCodes.NotFound, detail: undefined })).toEqual({
    type: 'about:blank',
    title: 'Not Found',
    status: 404,
    code: 'Tars.NotFound',
  })
})

it('keeps field errors and the trace id', () => {
  const body = problem({
    status: 400,
    code: TarsErrorCodes.Validation,
    errors: [{ pointer: '#/quantity', detail: 'Quantity must be greater than zero.' }],
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  })
  expect(body.title).toBe('Bad Request')
  expect(body.errors).toHaveLength(1)
  expect(body.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736')
})

describe('problemFor', () => {
  it('keeps what a TarsError brings', () => {
    const error = validationError([{ pointer: '#/quantity', detail: 'Must be positive.' }], 'Orders.Invalid', 'Bad order.')
    expect(problemFor(error, { instance: '/orders', traceId: 'a'.repeat(32) })).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      code: 'Orders.Invalid',
      detail: 'Bad order.',
      errors: [{ pointer: '#/quantity', detail: 'Must be positive.' }],
      instance: '/orders',
      traceId: 'a'.repeat(32),
    })
  })

  it('fills code and detail from the type', () => {
    expect(problemFor(notFound())).toMatchObject({ status: 404, code: 'Tars.NotFound', detail: 'Resource not found.' })
    expect(problemFor(businessError('Orders.Closed'))).toMatchObject({ status: 422, title: 'Unprocessable Content', code: 'Orders.Closed' })
  })

  it('hides anything else behind a 500', () => {
    const body = problemFor(new Error('connection string leaked'))
    expect(body).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'Tars.InternalServerError',
      detail: 'An unexpected error occurred.',
    })
  })

  it('translates the default details', () => {
    expect(problemFor(notFound(), { details: { 'not-found': 'Recurso não encontrado.' } }).detail).toBe('Recurso não encontrado.')
  })
})

describe('problemForStatus', () => {
  it('uses the type of the status, else Tars.HttpError', () => {
    expect(problemForStatus(404)).toMatchObject({ code: 'Tars.NotFound', detail: 'Resource not found.' })
    expect(problemForStatus(405)).toEqual({ type: 'about:blank', title: 'Method Not Allowed', status: 405, code: 'Tars.HttpError' })
    expect(problemForStatus(429)).toMatchObject({ status: 429, code: 'Tars.RateLimited' })
    expect(problemForStatus(503)).toMatchObject({ code: 'Tars.InternalServerError' })
  })
})

it('builds JSON Pointers as URI fragments, escaping ~ and /', () => {
  expect(pointerFor(['items', 0, 'quantity'])).toBe('#/items/0/quantity')
  expect(pointerFor(['a/b', 'c~d'])).toBe('#/a~1b/c~0d')
  expect(pointerFor([])).toBe('#')
})
