import type { Cache } from '@leonardopottmayer/tars-caching'
import { currentTenant } from '@leonardopottmayer/tars-multitenancy'
import { currentUser } from '@leonardopottmayer/tars-user-context'

// The parts of spec/headers.md, "Rate limits", that every implementation computes the same way (IETF draft
// draft-ietf-httpapi-ratelimit-headers-12).

export const RATE_LIMIT_POLICY_HEADER = 'RateLimit-Policy'
export const RATE_LIMIT_HEADER = 'RateLimit'

const POLICY_NAME = /^[a-z][a-z0-9-]*$/

/** Whether a policy name is lowercase letters, digits and hyphens, starting with a letter. */
export const isValidPolicyName = (name: string): boolean => POLICY_NAME.test(name)

/** The Unix second the window of `nowMs` starts at: the largest multiple of the window. */
export const windowStart = (nowMs: number, windowSeconds: number): number =>
  Math.floor(Math.floor(nowMs / 1000) / windowSeconds) * windowSeconds

/** The whole seconds left in the window of `nowMs`, rounded up. */
export const reset = (nowMs: number, windowSeconds: number): number =>
  Math.ceil(((windowStart(nowMs, windowSeconds) + windowSeconds) * 1000 - nowMs) / 1000)

/** The default partition: the user when signed in, the address otherwise; `-` for what is missing. */
export const partition = (tenant: string | undefined, subject: string | undefined, address: string | undefined): string =>
  `${tenant || '-'}:${subject ? `user:${subject}` : `ip:${address || '-'}`}`

/** The cache key of a counter. */
export const counterKey = (policy: string, partitionKey: string, start: number): string => `ratelimit:${policy}:${partitionKey}:${start}`

/** The `RateLimit-Policy` field. */
export const policyField = (policy: string, quota: number, windowSeconds: number): string => `"${policy}";q=${quota};w=${windowSeconds}`

/** The `RateLimit` field: what is left (never below 0) and the seconds until the window ends. */
export const rateLimitField = (policy: string, quota: number, count: number, resetSeconds: number): string =>
  `"${policy}";a=${Math.max(0, quota - count)};w=${resetSeconds}`

/** At most `quota` requests per `window` seconds, per partition. */
export interface RateLimitPolicy {
  quota: number
  window: number
}

export interface RateLimitsOptions {
  /** Where counters live: Redis when several instances serve the API. Needs `increment`. */
  cache: Cache
  /** The policies, by name (`login`, `api`). */
  policies: Record<string, RateLimitPolicy>
  /** Called when a counter can't be reached; the request goes through. */
  onError?: (error: unknown) => void
  /** The clock, for tests. Default `Date.now`. */
  now?: () => number
}

/** The request past the quota: tars-http answers it as a 429 `Tars.RateLimited`, with its headers. */
export class RateLimitedError extends Error {
  override name = 'RateLimitedError'
  readonly status = 429
  constructor(readonly headers: Record<string, string>) {
    super('Too many requests.')
  }
}

export interface RateLimits {
  /**
   * Counts a request under a policy. Resolves to the fields to put on the answer (none when the counter can't be
   * reached); throws `RateLimitedError`, carrying them and `Retry-After`, for the request past the quota. The partition
   * defaults to tars-multitenancy's tenant and tars-user-context's user, or `address` when anonymous.
   */
  hit(policy: string, caller: { address?: string; partition?: string }): Promise<Record<string, string>>
}

/** The engine every adapter uses. Fails fast on an invalid policy. */
export function rateLimits({ cache, policies, onError, now = Date.now }: RateLimitsOptions): RateLimits {
  for (const [name, p] of Object.entries(policies))
    if (!isValidPolicyName(name) || !(Number.isInteger(p.quota) && p.quota > 0) || !(Number.isInteger(p.window) && p.window > 0))
      throw new RangeError(`rateLimits: policy '${name}' needs a name of lowercase letters, digits and hyphens starting with a letter, and a positive whole quota and window.`)

  return {
    async hit(name, caller) {
      const policy = policies[name]
      if (!policy) throw new Error(`rateLimits: no policy named '${name}'.`)
      const nowMs = now()
      const resetSeconds = reset(nowMs, policy.window)
      const key = caller.partition ?? partition(currentTenant()?.key, currentUser()?.id, caller.address)
      let count: number
      try {
        count = await cache.increment(counterKey(name, key, windowStart(nowMs, policy.window)), { ttlMs: resetSeconds * 1000 })
      } catch (error) {
        onError?.(error)
        return {}
      }
      const headers = {
        [RATE_LIMIT_POLICY_HEADER]: policyField(name, policy.quota, policy.window),
        [RATE_LIMIT_HEADER]: rateLimitField(name, policy.quota, count, resetSeconds),
      }
      if (count > policy.quota) throw new RateLimitedError({ ...headers, 'Retry-After': String(resetSeconds) })
      return headers
    },
  }
}
