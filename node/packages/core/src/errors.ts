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
  IdempotencyKeyMissing: 'Tars.IdempotencyKeyMissing',
  IdempotencyKeyReused: 'Tars.IdempotencyKeyReused',
  IdempotencyInProgress: 'Tars.IdempotencyInProgress',
} as const

const ERROR_CODE = /^[A-Z][A-Za-z0-9]*(\.[A-Z][A-Za-z0-9]*)+$/

/** Whether a code follows `Area.PascalCase`: two or more segments, each starting with an uppercase letter. */
export const isErrorCode = (code: string): boolean => ERROR_CODE.test(code)
