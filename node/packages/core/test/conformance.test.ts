import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { decimalEquals, type ErrorType, isDecimalString, isErrorCode, problemFor, statusFor, TarsError } from '../src/index.js'

describe('spec conformance', () => {
  const codes = vectors<{ cases: { code: string; valid: boolean }[] }>('error-codes')
  it.each(codes.cases)('error code "$code" valid=$valid', ({ code, valid }) => {
    expect(isErrorCode(code)).toBe(valid)
  })

  const statuses = vectors<{ cases: { type: ErrorType; status: number }[] }>('http-error-status')
  it.each(statuses.cases)('error type $type answers $status', ({ type, status }) => {
    expect(statusFor(type)).toBe(status)
  })
  it.each(statuses.cases)('a thrown $type error is answered with $status and a valid code', ({ type, status }) => {
    const body = problemFor(new TarsError(type))
    expect(body.status).toBe(status)
    expect(isErrorCode(body.code)).toBe(true)
  })

  const decimals = vectors<{ parse: { value: string; valid: boolean }[]; equal: { a: string; b: string; equal: boolean }[] }>(
    'json-decimals',
  )
  it.each(decimals.parse)('decimal "$value" valid=$valid', ({ value, valid }) => {
    expect(isDecimalString(value)).toBe(valid)
  })
  it.each(decimals.equal)('"$a" equals "$b": $equal', ({ a, b, equal }) => {
    expect(decimalEquals(a, b)).toBe(equal)
  })
})
