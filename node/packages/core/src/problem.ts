import { STATUS_CODES } from 'node:http'
import { type ErrorType, statusFor, TarsError, TarsErrorCodes } from './errors.js'

/** The content type of a Problem Details body (RFC 9457). */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json'

/** One field that failed validation: a JSON Pointer to it in the request body, as a URI fragment (`#/items/0/quantity`). */
export interface ProblemFieldError {
  pointer: string
  detail: string
  code?: string
}

/** An error body (spec/http-responses.md): RFC 9457 members plus the Tars extensions `code`, `errors` and `traceId`. */
export interface HttpProblem {
  type: string
  title: string
  status: number
  detail?: string
  instance?: string
  code: string
  errors?: ProblemFieldError[]
  traceId?: string
}

export interface ProblemInit {
  status: number
  code: string
  detail?: string
  title?: string
  type?: string
  instance?: string
  errors?: ProblemFieldError[]
  traceId?: string
}

// Node still has the RFC 7231 phrase for 422; RFC 9110 renamed it.
const TITLES: Record<number, string> = { 422: 'Unprocessable Content' }

/** Builds a Problem Details body. `type` defaults to `about:blank` and `title` to the status's reason phrase. */
export function problem(init: ProblemInit): HttpProblem {
  const { status, code, type = 'about:blank', title = TITLES[status] ?? STATUS_CODES[status] ?? 'Error', ...rest } = init
  const body: HttpProblem = { type, title, status, code }

  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) Object.assign(body, { [key]: value })
  }

  return body
}

const FALLBACK_CODE: Record<ErrorType, string> = {
  validation: TarsErrorCodes.Validation,
  unauthorized: TarsErrorCodes.Unauthorized,
  forbidden: TarsErrorCodes.Forbidden,
  'not-found': TarsErrorCodes.NotFound,
  conflict: TarsErrorCodes.Conflict,
  business: TarsErrorCodes.Business,
  unexpected: TarsErrorCodes.InternalServerError,
}

/** The `detail` of an error that brings none; the same English messages as the .NET packages. */
export const DEFAULT_DETAILS: Record<ErrorType, string> = {
  validation: 'One or more validation errors occurred.',
  unauthorized: 'Authentication required.',
  forbidden: 'Access denied.',
  'not-found': 'Resource not found.',
  conflict: 'A conflict occurred.',
  business: 'Invalid request.',
  unexpected: 'An unexpected error occurred.',
}

export interface ProblemOptions {
  /** The request path. */
  instance?: string
  /** Included only when given: the services decide whether to expose it. */
  traceId?: string
  /** Replaces the default `detail` per type, to translate them, for example. */
  details?: Partial<Record<ErrorType, string>>
}

/**
 * The Problem Details for anything thrown: a `TarsError` keeps its type, code, detail and field errors; anything else
 * is a 500 with a generic detail, never the exception's message.
 */
export function problemFor(error: unknown, options: ProblemOptions = {}): HttpProblem {
  const type: ErrorType = error instanceof TarsError ? error.type : 'unexpected'
  const tars = error instanceof TarsError ? error : undefined

  return problem({
    status: statusFor(type),
    code: tars?.code ?? FALLBACK_CODE[type],
    detail: tars?.detail ?? options.details?.[type] ?? DEFAULT_DETAILS[type],
    errors: tars?.errors,
    instance: options.instance,
    traceId: options.traceId,
  })
}

const STATUS_TYPE: Record<number, ErrorType> = { 400: 'validation', 401: 'unauthorized', 403: 'forbidden', 404: 'not-found', 409: 'conflict', 422: 'business' }

/**
 * The Problem Details for a status the framework answers by itself (no route, a malformed body, a method not allowed):
 * the type's code and detail when the status has a type, `Tars.RateLimited` for a 429, else `Tars.HttpError`.
 */
export function problemForStatus(status: number, options: ProblemOptions & { detail?: string } = {}): HttpProblem {
  const type = STATUS_TYPE[status] ?? (status >= 500 ? 'unexpected' : undefined)
  return problem({
    status,
    code: type ? FALLBACK_CODE[type] : status === 429 ? TarsErrorCodes.RateLimited : TarsErrorCodes.HttpError,
    detail: options.detail ?? (type ? (options.details?.[type] ?? DEFAULT_DETAILS[type]) : undefined),
    instance: options.instance,
    traceId: options.traceId,
  })
}

/** A JSON Pointer (RFC 6901) as a URI fragment for a path in the request body: `['items', 0, 'quantity']` → `#/items/0/quantity`. */
export const pointerFor = (path: readonly PropertyKey[]): string =>
  '#' + path.map((s) => '/' + String(s).replaceAll('~', '~0').replaceAll('/', '~1')).join('')
