import type { IncomingMessage, ServerResponse } from 'node:http'
import { CORRELATION_HEADER, contextFromHeaders, runWithContext } from './index.js'

/**
 * Middleware in the `(req, res, next)` shape: Express, NestJS (`consumer.apply(tarsContext())`, on Express or
 * Fastify) and a plain `node:http` server. Echoes the correlation id on the response and runs the rest of the
 * request inside the context.
 */
export function tarsContext() {
  return (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void): void => {
    const context = contextFromHeaders((name) => {
      const value = req.headers[name.toLowerCase()]
      return Array.isArray(value) ? value[0] : value
    })

    res.setHeader(CORRELATION_HEADER, context.correlationId)
    runWithContext(context, () => next())
  }
}
