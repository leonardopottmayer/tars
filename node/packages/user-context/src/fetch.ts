import { type Authenticator, InvalidTokenError, invalidTokenAnswer, runWithUser } from './index.js'

/**
 * Wraps a Fetch API handler (a Next.js route handler) so it runs with the request's user; a refused token is answered
 * with a 401. `export const GET = withTarsContext(withTarsUser(handler, authenticate))`.
 */
export function withTarsUser<A extends unknown[]>(
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
  authenticate: Authenticator,
): (request: Request, ...rest: A) => Promise<Response> {
  return async (request, ...rest) => {
    let user
    try {
      user = await authenticate((name) => request.headers.get(name))
    } catch (error) {
      if (!(error instanceof InvalidTokenError)) throw error
      const answer = invalidTokenAnswer(new URL(request.url).pathname)
      return new Response(answer.body, { status: answer.status, headers: answer.headers })
    }

    return runWithUser(user, () => handler(request, ...rest))
  }
}
