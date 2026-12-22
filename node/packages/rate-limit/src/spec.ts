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
