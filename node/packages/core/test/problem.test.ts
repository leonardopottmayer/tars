import { expect, it } from 'vitest'
import { problem, TarsErrorCodes } from '../src/index.js'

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
