import { CORRELATION_HEADER, contextFromHeaders, runWithContext } from './index.js'

/**
 * Wraps a Fetch API handler (`(request) => Response`): Next.js route handlers, and any runtime built on `Request`
 * and `Response`. `export const GET = withTarsContext(async (request) => ...)`.
 */
export function withTarsContext<A extends unknown[]>(
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
): (request: Request, ...rest: A) => Promise<Response> {
  return async (request, ...rest) => {
    const context = contextFromHeaders((name) => request.headers.get(name))
    const response = await runWithContext(context, () => handler(request, ...rest))
    // Some responses (Response.redirect, a fetch result) have immutable headers; copy them before writing.
    const out = new Response(response.body, response)
    out.headers.set(CORRELATION_HEADER, context.correlationId)

    return out
  }
}
