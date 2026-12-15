import type { Request, RequestHandler } from 'express'
import { RateLimitedError, type RateLimits } from './index.js'

/**
 * A rate limit policy on an Express route (or a NestJS one, through `consumer.apply(...)`): mount it after the user and
 * tenant middlewares. The address is `req.ip`: behind a proxy, set Express's `trust proxy`. The refusal goes to `next`,
 * for tars-http's `tarsErrors` to answer.
 */
export function rateLimited(engine: RateLimits, policy: string, { partition }: { partition?: (req: Request) => string } = {}): RequestHandler {
  return (req, res, next) => {
    engine.hit(policy, { address: req.ip, partition: partition?.(req) }).then(
      (headers) => (res.set(headers), next()),
      (error: unknown) => {
        if (error instanceof RateLimitedError) res.set(error.headers)
        next(error)
      },
    )
  }
}
