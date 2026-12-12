import type { IncomingMessage, ServerResponse } from 'node:http'
import { type Authenticator, InvalidTokenError, invalidTokenAnswer, runWithUser } from './index.js'

/**
 * Middleware in the `(req, res, next)` shape: Express, NestJS (`consumer.apply(tarsUser(bearer(...)))`) and a plain
 * `node:http` server. Runs the rest of the request with its user; a refused token is answered with a 401.
 */
export function tarsUser(authenticate: Authenticator) {
  return (req: IncomingMessage & { originalUrl?: string }, res: ServerResponse, next: (error?: unknown) => void): void => {
    authenticate((name) => {
      const value = req.headers[name.toLowerCase()]
      return Array.isArray(value) ? value[0] : value
    }).then(
      (user) => runWithUser(user, () => next()),
      (error: unknown) => {
        if (!(error instanceof InvalidTokenError)) return next(error)
        const answer = invalidTokenAnswer((req.originalUrl ?? req.url)?.split('?')[0])
        res.writeHead(answer.status, answer.headers).end(answer.body)
      },
    )
  }
}
