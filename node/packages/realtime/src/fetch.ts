import { openEventStream, type RealtimeEndpointOptions } from './serve.js'

export type { RealtimeEndpointOptions } from './serve.js'

/**
 * A Server-Sent Events endpoint (spec/realtime.md) as a Fetch API handler: a Next.js route handler
 * (`export const GET = serverSentEvents({ hub, authenticate })`). WebSocket needs a long-lived server, which a Next.js
 * route handler is not: serve it from a custom server with `attachWebSocket` of `./node`.
 */
export function serverSentEvents(options: RealtimeEndpointOptions<Request>) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const opened = await openEventStream(options, { header: (name) => request.headers.get(name), host: request.headers.get('host'), url: url.pathname + url.search }, request)
    if ('status' in opened) return new Response(opened.body, { status: opened.status, headers: opened.headers })

    const encoder = new TextEncoder()
    let stop = () => {}
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          stop = opened.start({
            write: (text) => {
              controller.enqueue(encoder.encode(text))
              return (controller.desiredSize ?? 0) >= -options.hub.options.maxBufferedBytes
            },
            end: () => controller.close(),
          })
          request.signal.addEventListener('abort', () => stop())
        },
        cancel: () => stop(),
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 0 }),
    )

    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' } })
  }
}
