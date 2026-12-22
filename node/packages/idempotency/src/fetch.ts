import { IDEMPOTENCY_KEY_HEADER, type Idempotency, REPLAYED_HEADER } from './index.js'

/**
 * Idempotency-Key on a Fetch API handler (a Next.js route handler). Refusals are thrown: compose with tars-http's
 * `withTarsHttp` outside it, and with the user and tenant wrappers outside that.
 */
export function withIdempotency<A extends unknown[]>(
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
  engine: Idempotency,
  { required = true }: { required?: boolean } = {},
) {
  return async (request: Request, ...rest: A): Promise<Response> => {
    const url = new URL(request.url)
    const decision = await engine.begin({
      method: request.method,
      target: url.pathname + url.search,
      body: new Uint8Array(await request.clone().arrayBuffer()),
      header: request.headers.get(IDEMPOTENCY_KEY_HEADER) ?? undefined,
      required,
    })

    if (decision.action === 'run-without') return handler(request, ...rest)

    if (decision.action === 'replay') {
      const { status, contentType, location, body } = decision.response
      const headers = new Headers({ [REPLAYED_HEADER]: 'true' })
      if (contentType) headers.set('content-type', contentType)
      if (location) headers.set('location', location)
      return new Response(body.length ? Buffer.from(body) : null, { status, headers })
    }

    let response: Response
    try {
      response = await handler(request, ...rest)
    } catch (error) {
      await decision.finish(undefined)
      throw error
    }

    await decision.finish({
      status: response.status,
      contentType: response.headers.get('content-type') ?? undefined,
      location: response.headers.get('location') ?? undefined,
      body: new Uint8Array(await response.clone().arrayBuffer()),
    })

    return response
  }
}
