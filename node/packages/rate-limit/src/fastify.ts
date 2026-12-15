import type { FastifyReply, FastifyRequest } from 'fastify'
import { RateLimitedError, type RateLimits } from './index.js'

/**
 * A rate limit policy on a Fastify route: `app.post('/login', { onRequest: [setUser, rateLimitHook(engine, 'login')] }, handler)`,
 * after the hooks that set the user and tenant. The address is `request.ip`: behind a proxy, set `trustProxy`. The
 * refusal is thrown, for tars-http's `tarsHttp` to answer.
 */
export function rateLimitHook(engine: RateLimits, policy: string, { partition }: { partition?: (request: FastifyRequest) => string } = {}) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      reply.headers(await engine.hit(policy, { address: request.ip, partition: partition?.(request) }))
    } catch (error) {
      if (error instanceof RateLimitedError) reply.headers(error.headers)
      throw error
    }
  }
}
