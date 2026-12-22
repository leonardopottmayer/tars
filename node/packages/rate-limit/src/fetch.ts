import type { RateLimits } from './index.js'

/**
 * A rate limit policy on a Fetch API handler (a Next.js route handler). The refusal is thrown, carrying its headers:
 * compose with tars-http's `withTarsHttp` outside it, and with the user and tenant wrappers outside that. A Request
 * has no client address: pass `address` (on Vercel, `x-forwarded-for`), or every anonymous caller shares one counter.
 */
export function withRateLimit<A extends unknown[]>(
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
  engine: RateLimits,
  policy: string,
  { address, partition }: { address?: (request: Request) => string | undefined; partition?: (request: Request) => string } = {},
) {
  return async (request: Request, ...rest: A): Promise<Response> => {
    const headers = await engine.hit(policy, { address: address?.(request), partition: partition?.(request) })
    const response = await handler(request, ...rest)
    if (Object.keys(headers).length === 0) return response

    const answer = new Response(response.body, response)
    for (const [name, value] of Object.entries(headers)) answer.headers.set(name, value)

    return answer
  }
}
