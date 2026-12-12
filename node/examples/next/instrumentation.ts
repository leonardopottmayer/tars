// Next.js calls register() once at startup. Its own spans (requests, rendering) then go to OpenTelemetry, configured
// by the OTEL_* variables.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startObservability } = await import('@leonardopottmayer/tars-observability')
    startObservability()
  }
}
