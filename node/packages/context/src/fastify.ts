import type { IncomingHttpHeaders } from 'node:http'
import { CORRELATION_HEADER, contextFromHeaders, runWithContext } from './index.js'

// Structural types, so the package needs no dependency on fastify.
interface FastifyLike {
  addHook(
    name: 'onRequest',
    hook: (request: { headers: IncomingHttpHeaders }, reply: { header(name: string, value: string): unknown }, done: () => void) => void,
  ): unknown
}

/**
 * Fastify plugin: `app.register(tarsContext)`. Registered at the root, it applies to every route (it skips Fastify's
 * encapsulation, like `fastify-plugin`).
 */
export function tarsContext(app: FastifyLike, _options: unknown, done: () => void): void {
  app.addHook('onRequest', (request, reply, next) => {
    const context = contextFromHeaders((name) => {
      const value = request.headers[name.toLowerCase()]
      return Array.isArray(value) ? value[0] : value
    })

    reply.header(CORRELATION_HEADER, context.correlationId)
    runWithContext(context, next)
  })
  done()
}

Object.assign(tarsContext, { [Symbol.for('skip-override')]: true })
