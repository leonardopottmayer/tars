import { currentContext } from '@leonardopottmayer/tars-context'
import {
  type HttpProblem,
  pointerFor,
  problemFor,
  problemForStatus,
  type ProblemOptions,
  TarsError,
  validationError,
} from '@leonardopottmayer/tars-core'
import type { StandardSchemaV1 } from '@standard-schema/spec'

export interface HttpOptions {
  /** Put the request's trace id in error bodies and envelopes. Off by default, as in .NET. */
  includeTraceId?: boolean
  /** Replaces the default `detail` per error type, to translate them, for example. */
  details?: ProblemOptions['details']
}

const traceIdIf = (options: HttpOptions) => (options.includeTraceId ? currentContext()?.traceId : undefined)

/**
 * The Problem Details answering anything thrown in a request. A `TarsError` keeps its type, code and detail. An error
 * a framework or library raises with an HTTP status (`status` or `statusCode`: a malformed body, a payload too large)
 * gets the code of that status. Anything else is a 500 that reveals nothing about the exception.
 */
export function problemForError(error: unknown, path: string | undefined, options: HttpOptions = {}): HttpProblem {
  const common = { instance: path, traceId: traceIdIf(options), details: options.details }
  const status = (error as { status?: unknown; statusCode?: unknown } | null)?.status ?? (error as { statusCode?: unknown } | null)?.statusCode
  if (!(error instanceof TarsError) && typeof status === 'number' && status >= 400 && status < 500)
    return problemForStatus(status, common)
  return problemFor(error, common)
}

/** The Problem Details for a status answered without an error: no route matched, for example. */
export const problemForPath = (status: number, path: string | undefined, options: HttpOptions = {}) =>
  problemForStatus(status, { instance: path, traceId: traceIdIf(options), details: options.details })

/**
 * Validates `value` with any Standard Schema library (Zod, Valibot, ArkType...) and returns the parsed value, or throws
 * a validation `TarsError` whose field errors point at each invalid field (`#/items/0/quantity`), answered as a 400.
 */
export async function parse<S extends StandardSchemaV1>(schema: S, value: unknown): Promise<StandardSchemaV1.InferOutput<S>> {
  const result = await schema['~standard'].validate(value)
  if (!result.issues) return result.value
  throw validationError(
    result.issues.map((issue) => ({
      pointer: pointerFor((issue.path ?? []).map((s) => (typeof s === 'object' ? s.key : s))),
      detail: issue.message,
    })),
  )
}

/**
 * The JSON replacer for the spec's conventions: a `bigint` (an int64 beyond 2^53) is written as a string, which
 * `JSON.stringify` would otherwise refuse. Dates already serialize as RFC 3339 in UTC.
 */
export const tarsJsonReplacer = (_key: string, value: unknown): unknown => (typeof value === 'bigint' ? value.toString() : value)

/** `JSON.stringify` with `tarsJsonReplacer`. */
export const stringify = (value: unknown): string => JSON.stringify(value, tarsJsonReplacer)

export interface PaginationInfo {
  page: number
  pageSize: number
  totalCount: number
}

/**
 * The pagination headers of a list response (spec/http-responses.md). Browsers only show them to scripts listed in
 * `Access-Control-Expose-Headers`.
 */
export const paginationHeaders = ({ page, pageSize, totalCount }: PaginationInfo): Record<string, string> => ({
  'X-Pagination-Page': String(page),
  'X-Pagination-PageSize': String(pageSize),
  'X-Pagination-TotalCount': String(totalCount),
  'X-Pagination-TotalPages': String(pageSize > 0 ? Math.ceil(totalCount / pageSize) : 0),
})

/** The optional success envelope, the same as the .NET packages: `{ success, data, traceId }`. Errors are never wrapped. */
export interface Envelope<T = unknown> {
  success: true
  data: T
  traceId?: string
}

export const envelope = <T>(data: T, options: HttpOptions = {}): Envelope<T> => {
  const traceId = traceIdIf(options)
  return traceId ? { success: true, data, traceId } : { success: true, data }
}
