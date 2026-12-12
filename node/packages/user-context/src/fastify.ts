import type { IncomingHttpHeaders } from 'node:http'
import { type Authenticator, InvalidTokenError, invalidTokenAnswer, runWithUser } from './index.js'

// Structural types, so the package needs no dependency on fastify.
interface FastifyLike {
  addHook(
    name: 'onRequest',
    hook: (
      request: { headers: IncomingHttpHeaders; url: string },
      reply: { code(status: number): unknown; headers(values: Record<string, string>): unknown; send(body: string): unknown },
      done: (error?: Error) => void,
    ) => void,
  ): unknown
}

/**
 * Fastify plugin: `app.register(tarsUser, { authenticate: bearer(...) })`. Registered at the root, it applies to every
 * route. A refused token is answered with a 401.
 */
export function tarsUser(app: FastifyLike, options: { authenticate: Authenticator }, done: () => void): void {
  app.addHook('onRequest', (request, reply, next) => {
    options
      .authenticate((name) => {
        const value = request.headers[name.toLowerCase()]
        return Array.isArray(value) ? value[0] : value
      })
      .then(
        (user) => runWithUser(user, () => next()),
        (error: unknown) => {
          if (!(error instanceof InvalidTokenError)) return next(error as Error)
          const answer = invalidTokenAnswer(request.url.split('?')[0])
          reply.code(answer.status)
          reply.headers(answer.headers)
          reply.send(answer.body)
        },
      )
  })
  done()
}

Object.assign(tarsUser, { [Symbol.for('skip-override')]: true })
