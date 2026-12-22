import { currentContext } from '@leonardopottmayer/tars-context'
import type { ProblemOptions } from '@leonardopottmayer/tars-core'

export interface HttpOptions {
  /** Put the request's trace id in error bodies and envelopes. Off by default, as in .NET. */
  includeTraceId?: boolean
  /** Replaces the default `detail` per error type, to translate them, for example. */
  details?: ProblemOptions['details']
}

export const traceIdIf = (options: HttpOptions) => (options.includeTraceId ? currentContext()?.traceId : undefined)
