import { type ErrorType, type HttpProblem, problemFor, TarsError } from '@leonardopottmayer/tars-core'
import { any, decode, field, fields, strings, varintField } from './protobuf.js'

/** A gRPC status as spec/grpc.md writes one: the code, the message and the `grpc-status-details-bin` bytes. */
export interface GrpcStatus {
  code: number
  message: string
  /** A `google.rpc.Status`: the same code and message, an `ErrorInfo` with the Tars code and a `BadRequest` for field errors. */
  details: Uint8Array
}

export const STATUS_DETAILS_KEY = 'grpc-status-details-bin'
const DOMAIN = 'tars'
const ERROR_INFO = 'type.googleapis.com/google.rpc.ErrorInfo'
const BAD_REQUEST = 'type.googleapis.com/google.rpc.BadRequest'

const CODES: Record<number, number> = { 400: 3, 401: 16, 403: 7, 404: 5, 409: 6, 422: 9, 429: 8, 503: 14 }

/** The gRPC code of an HTTP status (spec/grpc.md, "The status code"). */
export const grpcCodeFor = (status: number): number => CODES[status] ?? (status >= 500 ? 13 : 2)

const TYPES: Record<number, ErrorType> = { 3: 'validation', 11: 'validation', 16: 'unauthorized', 7: 'forbidden', 5: 'not-found', 6: 'conflict', 10: 'conflict', 9: 'business' }

/** The error type of a gRPC code (spec/grpc.md, "Reading a failure"). */
export const errorTypeFor = (code: number): ErrorType => TYPES[code] ?? 'unexpected'

/** The status a server answers for a Problem Details body. */
export function toGrpcStatus(problem: HttpProblem): GrpcStatus {
  const code = grpcCodeFor(problem.status)
  const message = problem.detail ?? problem.title
  const details = [any(ERROR_INFO, [...field(1, problem.code), ...field(2, DOMAIN)])]

  if (problem.errors?.length)
    details.push(any(BAD_REQUEST, problem.errors.flatMap((e) => field(1, Uint8Array.from([...field(1, e.pointer), ...field(2, e.detail), ...field(3, e.code ?? '')])))))

  const bytes = [...varintField(1, code), ...field(2, message), ...details.flatMap((d) => field(3, Uint8Array.from(d)))]

  return { code, message, details: Uint8Array.from(bytes) }
}

/**
 * The Tars error a client reads from a status: the code of the `tars` `ErrorInfo` (else the type's framework code), the
 * type from the gRPC code, the message as detail, and the field errors of a `BadRequest`. `details` is the
 * `grpc-status-details-bin` value, when the status has one.
 */
export function fromGrpcStatus(code: number, message: string, details?: Uint8Array | null): TarsError {
  const type = errorTypeFor(code)
  let reason: string | undefined
  let errors: { pointer: string; detail: string; code?: string }[] | undefined

  // ponytail: details that aren't valid protobuf are ignored rather than failing the read; the code and message still hold.
  try {
    for (const [n, detail] of details ? fields(details) : []) {
      if (n !== 3 || !(detail instanceof Uint8Array)) continue

      const parts: Record<number, Uint8Array> = {}
      for (const [k, v] of fields(detail)) if (v instanceof Uint8Array) parts[k] = v

      const typeUrl = parts[1] ? decode(parts[1]) : ''
      if (typeUrl === ERROR_INFO && reason === undefined) {
        const info = strings(parts[2] ?? new Uint8Array())
        if (info[2] === DOMAIN && info[1]) reason = info[1]
      } else if (typeUrl === BAD_REQUEST)
        errors = [...fields(parts[2] ?? new Uint8Array())]
          .filter(([k, v]) => k === 1 && v instanceof Uint8Array)
          .map(([, v]) => {
            const f = strings(v as Uint8Array)
            return { pointer: f[1] ?? '', detail: f[2] ?? '', ...(f[3] ? { code: f[3] } : {}) }
          })
    }
  } catch {}

  return new TarsError(type, { code: reason ?? problemFor(new TarsError(type)).code, detail: message, ...(errors ? { errors } : {}) })
}
