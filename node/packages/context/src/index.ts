import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

/** The header that ties logs together across services (spec/headers.md). */
export const CORRELATION_HEADER = 'X-Correlation-ID'

/** What a request carries through every `await` without being passed by hand. */
export interface TarsContext {
  /** The id that ties logs together: from `X-Correlation-ID`, else the trace id, else a new one. */
  readonly correlationId: string
  /** The W3C trace id from `traceparent`, when the request has one. */
  readonly traceId?: string
}

const storage = new AsyncLocalStorage<TarsContext>()

/** Runs `fn` with `context` as the current context, for everything it calls and awaits. */
export const runWithContext = <T>(context: TarsContext, fn: () => T): T => storage.run(context, fn)

/** The context of the running request, or `undefined` outside one (a startup task, a timer started elsewhere). */
export const currentContext = (): TarsContext | undefined => storage.getStore()

// version-traceid-parentid-flags; an all-zero trace id is invalid (W3C Trace Context).
const TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/

/** Reads the context from request headers, as spec/headers.md says: correlation id, else trace id, else a new id. */
export function contextFromHeaders(header: (name: string) => string | null | undefined): TarsContext {
  const traceId = TRACEPARENT.exec(header('traceparent')?.trim() ?? '')?.[1]
  const validTraceId = traceId && !/^0+$/.test(traceId) ? traceId : undefined
  const correlationId = header(CORRELATION_HEADER)?.trim() || validTraceId || randomUUID()
  return validTraceId ? { correlationId, traceId: validTraceId } : { correlationId }
}
