import { PROBLEM_CONTENT_TYPE } from '@leonardopottmayer/tars-core'
import { envelope, type HttpOptions, problemForError, stringify } from './index.js'

/** `Response.json` with the spec's JSON conventions (a bigint as a string). */
export const json = (body: unknown, init?: ResponseInit): Response => {
  const headers = new Headers(init?.headers)
  headers.set('content-type', 'application/json')
  return new Response(stringify(body), { ...init, headers })
}

export interface FetchHttpOptions extends HttpOptions {
  /** Wrap successful JSON answers in the envelope; a 204 becomes a 200 with `data: null`. */
  envelope?: boolean
}

/**
 * Wraps a Fetch API handler (a Next.js route handler): anything it throws is answered as Problem Details, and with
 * `envelope: true` its successful JSON answers are wrapped. Compose with `withTarsContext` outside it.
 */
export function withTarsHttp<A extends unknown[]>(
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
  options: FetchHttpOptions = {},
) {
  return async (request: Request, ...rest: A): Promise<Response> => {
    let response: Response
    try {
      response = await handler(request, ...rest)
    } catch (error) {
      const body = problemForError(error, new URL(request.url).pathname, options)
      // A refusal raised on purpose (4xx) may carry headers for the answer: the Retry-After of a rate limit.
      const carried = body.status < 500 ? (error as { headers?: Record<string, string> }).headers : undefined
      return new Response(JSON.stringify(body), { status: body.status, headers: { ...carried, 'content-type': PROBLEM_CONTENT_TYPE } })
    }

    if (!options.envelope) return response
    if (response.status === 204) return json(envelope(null, options), { headers: response.headers })
    if (response.status >= 300 || !response.headers.get('content-type')?.startsWith('application/json')) return response

    const headers = new Headers(response.headers)
    headers.delete('content-length')

    return new Response(stringify(envelope(await response.json(), options)), { status: response.status, headers })
  }
}
