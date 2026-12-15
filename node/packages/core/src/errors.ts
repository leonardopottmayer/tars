/** The kind of failure, which decides the HTTP status (spec/http-responses.md, "Error types and status codes"). */
export type ErrorType = 'validation' | 'unauthorized' | 'forbidden' | 'not-found' | 'conflict' | 'business' | 'unexpected'

const STATUS: Readonly<Record<ErrorType, number>> = {
  validation: 400,
  unauthorized: 401,
  forbidden: 403,
  'not-found': 404,
  conflict: 409,
  business: 422,
  unexpected: 500,
}

/** The HTTP status every Tars service answers for an error type. */
export const statusFor = (type: ErrorType): number => STATUS[type]

/** Framework error codes, in the reserved `Tars.` area (spec/http-responses.md, "Error codes"). */
export const TarsErrorCodes = {
  InternalServerError: 'Tars.InternalServerError',
  Validation: 'Tars.Validation',
  Unauthorized: 'Tars.Unauthorized',
  Forbidden: 'Tars.Forbidden',
  NotFound: 'Tars.NotFound',
  Conflict: 'Tars.Conflict',
  Business: 'Tars.Business',
  HttpError: 'Tars.HttpError',
  PermissionDenied: 'Tars.PermissionDenied',
  FeatureDisabled: 'Tars.FeatureDisabled',
  RateLimited: 'Tars.RateLimited',
  TenantRequired: 'Tars.TenantRequired',
  TenantMismatch: 'Tars.TenantMismatch',
  IdempotencyKeyMissing: 'Tars.IdempotencyKeyMissing',
  IdempotencyKeyInvalid: 'Tars.IdempotencyKeyInvalid',
  IdempotencyKeyReused: 'Tars.IdempotencyKeyReused',
  IdempotencyInProgress: 'Tars.IdempotencyInProgress',
} as const

const ERROR_CODE = /^[A-Z][A-Za-z0-9]*(\.[A-Z][A-Za-z0-9]*)+$/

/** Whether a code follows `Area.PascalCase`: two or more segments, each starting with an uppercase letter. */
export const isErrorCode = (code: string): boolean => ERROR_CODE.test(code)

/** What a `TarsError` carries besides its type. Every member is optional: the type gives the defaults. */
export interface TarsErrorInit {
  /** `Area.Name`; defaults to the `Tars.*` code of the type. */
  code?: string
  /** Human-readable; defaults to a generic message for the type. Never put exception details here. */
  detail?: string
  /** Field errors, for validation. */
  errors?: { pointer: string; detail: string; code?: string }[]
  cause?: unknown
}

/**
 * An error the application raises on purpose. Thrown anywhere in a request, the HTTP adapters of tars-http answer it
 * as Problem Details with the status of its type; anything else thrown is answered as a 500 without its details.
 */
export class TarsError extends Error {
  readonly type: ErrorType
  readonly code: string | undefined
  readonly detail: string | undefined
  readonly errors: TarsErrorInit['errors']

  constructor(type: ErrorType, init: TarsErrorInit = {}) {
    super(init.detail ?? init.code ?? type, { cause: init.cause })
    this.name = 'TarsError'
    this.type = type
    this.code = init.code
    this.detail = init.detail
    this.errors = init.errors
  }

  get status(): number {
    return statusFor(this.type)
  }
}

const shorthand = (type: ErrorType) => (code?: string, detail?: string) =>
  new TarsError(type, code === undefined ? { detail } : { code, detail })

/** `throw notFound('Orders.NotFound', 'Order not found.')`: one per error type, code and detail optional. */
export const notFound = shorthand('not-found')
export const conflict = shorthand('conflict')
export const businessError = shorthand('business')
export const unauthorized = shorthand('unauthorized')
export const forbidden = shorthand('forbidden')
export const validationError = (errors: NonNullable<TarsErrorInit['errors']>, code?: string, detail?: string) =>
  new TarsError('validation', { errors, code, detail })
