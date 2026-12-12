import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

/** The header that ties logs together across services (spec/headers.md). */
export const CORRELATION_HEADER = 'X-Correlation-ID'

/** What a request carries through every `await` without being passed by hand. */
export interface TarsContext {
  /** The id that ties logs together: from `X-Correlation-ID`, else the trace id, else a new one. */
  readonly correlationId: string
  /** The W3C trace id from `traceparent`, else the one tracing started here (with tars-observability). */
  readonly traceId?: string
}

// Kept on globalThis, so copies of this package (a bundler gives each bundle its own, as Next.js does for
// instrumentation.ts and routes) share one context and one set of hooks.
const shared = ((globalThis as Record<symbol, unknown>)[Symbol.for('tars.context')] ??= {
  storage: new AsyncLocalStorage<TarsContext>(),
  hooks: {},
}) as { storage: AsyncLocalStorage<TarsContext>; hooks: ContextHooks }
const { storage } = shared

/** How another package (tars-observability) plugs tracing into the context, without this one depending on it. */
export interface ContextHooks {
  /** The current trace id, used when the request has no `traceparent` (a trace started here). */
  traceId?: () => string | undefined
  /** Called as each context starts, before `fn` runs: tags the active span, for example. */
  onStart?: (context: TarsContext) => void
}

/** Replaces the hooks. Called once at startup. */
export const setContextHooks = (next: ContextHooks): void => {
  shared.hooks = next
}

/** Runs `fn` with `context` as the current context, for everything it calls and awaits. */
export const runWithContext = <T>(context: TarsContext, fn: () => T): T =>
  storage.run(context, () => {
    shared.hooks.onStart?.(context)
    return fn()
  })

/** The context of the running request, or `undefined` outside one (a startup task, a timer started elsewhere). */
export const currentContext = (): TarsContext | undefined => storage.getStore()

// version-traceid-parentid-flags; an all-zero trace id is invalid (W3C Trace Context).
const TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/

/**
 * Reads the context from request headers, as spec/headers.md says: correlation id, else trace id (from `traceparent`
 * or the hooks), else a new id.
 */
export function contextFromHeaders(header: (name: string) => string | null | undefined): TarsContext {
  const traceId = TRACEPARENT.exec(header('traceparent')?.trim() ?? '')?.[1]
  const validTraceId = (traceId && !/^0+$/.test(traceId) ? traceId : undefined) ?? shared.hooks.traceId?.()
  const correlationId = header(CORRELATION_HEADER)?.trim() || validTraceId || randomUUID()
  return validTraceId ? { correlationId, traceId: validTraceId } : { correlationId }
}
