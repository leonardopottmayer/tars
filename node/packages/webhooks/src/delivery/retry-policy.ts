/** What an answer means for the message. */
export type WebhookOutcome = 'delivered' | 'retry' | 'disable'

/** Decides what an answer means and when the next attempt goes. */
export interface WebhookRetryPolicy {
  /** The outcome of an answer with `status` (undefined: no answer). */
  classify(status: number | undefined): WebhookOutcome
  /** Milliseconds after the failure at `failedAt` until the next attempt, before jitter; undefined when `failedAttempt` was the last. */
  nextDelayMs(failedAttempt: number, retryAfter: string | undefined, failedAt: Date): number | undefined
}

/** Standard Webhooks' schedule: the delay before each attempt, in milliseconds. */
export const DEFAULT_SCHEDULE_MS: readonly number[] = [0, 5, 300, 1_800, 7_200, 18_000, 36_000, 50_400, 72_000, 86_400].map((s) => s * 1000)

/**
 * spec/webhooks.md's outcomes and schedule: 2xx is delivered, 410 disables the endpoint, anything else retries after
 * the next delay of `scheduleMs`, or later when `Retry-After` (seconds or an HTTP date) asks for it.
 */
export function standardRetryPolicy(scheduleMs: readonly number[] = DEFAULT_SCHEDULE_MS): WebhookRetryPolicy {
  return {
    classify: (status) => (status !== undefined && status >= 200 && status <= 299 ? 'delivered' : status === 410 ? 'disable' : 'retry'),
    nextDelayMs(failedAttempt, retryAfter, failedAt) {
      if (failedAttempt < 1 || failedAttempt >= scheduleMs.length) return undefined

      const delay = scheduleMs[failedAttempt]!
      let asked: number | undefined

      if (retryAfter && /^\d+$/.test(retryAfter.trim())) asked = Number(retryAfter.trim()) * 1000
      else if (retryAfter && /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retryAfter.trim())) {
        const date = Date.parse(retryAfter)
        if (!Number.isNaN(date) && new Date(date).toUTCString() === retryAfter.trim()) asked = date - failedAt.getTime()
      }

      return asked !== undefined && asked > delay ? asked : delay
    },
  }
}
