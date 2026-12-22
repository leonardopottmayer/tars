import { register } from 'node:module'
import { context, isSpanContextValid, trace } from '@opentelemetry/api'
import { getRPCMetadata } from '@opentelemetry/core'
import { startNodeSdk, type StartSdkFromEnvOptions } from '@opentelemetry/sdk-node'
import { currentContext, setContextHooks } from '@leonardopottmayer/tars-context'

/** The span attribute and log field holding the correlation id (spec/headers.md); the same name as the .NET packages. */
export const CORRELATION_ATTRIBUTE = 'tars.correlation_id'

/**
 * Starts OpenTelemetry (traces, metrics and logs) and ties it to tars-context. Exporters, sampler and resource come
 * from the standard `OTEL_*` variables (`OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SDK_DISABLED`...),
 * unless `options` says otherwise. Pass the instrumentations the app uses. Call it before the app imports what they
 * instrument: from a file loaded with `node --import`, or from Next.js's `instrumentation.ts`.
 *
 * Every request context then takes the trace id of its request when it has no `traceparent`, and its correlation id
 * goes on the HTTP server span as `tars.correlation_id`.
 */
/** What `startObservability` returns: `shutdown()` sends what is buffered; call it before the process exits. */
export type ObservabilitySdk = { shutdown(): Promise<void> }

export function startObservability(options: StartSdkFromEnvOptions = {}): ObservabilitySdk {
  // Module ES imports are only patched through this loader hook (it resolves from this package).
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url)
  const sdk = startNodeSdk(options)

  setContextHooks({
    traceId: () => {
      const span = trace.getActiveSpan()?.spanContext()
      return span && isSpanContextValid(span) ? span.traceId : undefined
    },
    // The HTTP server span, not a framework's middleware span that may be active here.
    onStart: (c) =>
      (getRPCMetadata(context.active())?.span ?? trace.getActiveSpan())?.setAttribute(CORRELATION_ATTRIBUTE, c.correlationId),
  })

  return sdk
}

/**
 * Fields to add to every log line: the request's correlation id. For pino, `pino({ mixin: correlationFields })`; the
 * pino instrumentation adds `trace_id` and `span_id` and sends the logs over OTLP.
 */
export const correlationFields = (): Record<string, string> => {
  const c = currentContext()
  return c ? { [CORRELATION_ATTRIBUTE]: c.correlationId } : {}
}

/**
 * A `requestHook` for the undici instrumentation, which `register` sets: the Telegram Bot API puts the bot token in the
 * path (`/bot<token>/sendMessage`), so a client span's `url.full` would carry it. It masks the token as `***`. Pass it
 * yourself when you build the instrumentation: `new UndiciInstrumentation({ requestHook: maskBotTokens })`.
 */
export function maskBotTokens(span: { setAttribute(key: string, value: string): unknown }, request: { origin: string; path: string }): void {
  const masked = request.path.replace(/^(\/(?:file\/)?bot)[^/]+\//, '$1***/')
  if (masked === request.path) return
  span.setAttribute('url.full', `${request.origin}${masked}`)
  span.setAttribute('url.path', masked.split('?')[0]!)
}
