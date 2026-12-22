import { type HttpProblem, problemFor, problemForStatus, TarsError } from '@leonardopottmayer/tars-core'
import { type HttpOptions, traceIdIf } from './options.js'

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
