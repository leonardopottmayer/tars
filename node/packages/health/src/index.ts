// Health checks (spec/health.md): the body follows the IETF draft draft-inadarei-api-health-check-06.

export type HealthStatus = 'pass' | 'warn' | 'fail'

/** A check: resolves to its status (nothing is `pass`); a throw or a timeout is `fail`. */
export type HealthCheck = () => Promise<HealthStatus | void>

export interface HealthResult {
  name: string
  status: HealthStatus
  durationMs: number
}

/** A health answer, ready to send. */
export interface HealthAnswer {
  status: number
  headers: Record<string, string>
  body: string
}

export const HEALTH_CONTENT_TYPE = 'application/health+json'

/** `fail` when any check failed, else `warn` when any warned, else `pass`. */
export const overallStatus = (statuses: readonly HealthStatus[]): HealthStatus =>
  statuses.includes('fail') ? 'fail' : statuses.includes('warn') ? 'warn' : 'pass'

/** The health+json body: the status and each check's status and duration in whole milliseconds, never its error. */
export const healthBody = (results: readonly HealthResult[]) => ({
  status: overallStatus(results.map((r) => r.status)),
  checks: Object.fromEntries(
    results.map((r) => [r.name, [{ status: r.status, observedValue: Math.round(r.durationMs), observedUnit: 'ms' }]]),
  ),
})

export interface HealthOptions {
  /** The readiness checks, by name (`postgres`, `redis`). */
  checks?: Record<string, HealthCheck>
  /** How long a check gets before it counts as failed. Default 5 seconds. */
  timeoutMs?: number
  /** Hears each failed check with its error. Default: `console.error`. */
  onError?: (name: string, error: unknown) => void
  /** Replaces the health+json body; the status codes stay 200 and 503. */
  format?: (results: readonly HealthResult[], status: HealthStatus) => { contentType: string; body: string }
}

export interface Health {
  /** Liveness: no checks, answering is the proof. */
  live(): Promise<HealthAnswer>
  /** Readiness: every check, in parallel. */
  ready(): Promise<HealthAnswer>
}

/** The engine every adapter uses. */
export function health({
  checks = {},
  timeoutMs = 5_000,
  onError = (name, error) => console.error(`Health check '${name}' failed.`, error),
  format = (results) => ({ contentType: HEALTH_CONTENT_TYPE, body: JSON.stringify(healthBody(results)) }),
}: HealthOptions = {}): Health {
  if (!(timeoutMs > 0)) throw new RangeError('health: timeoutMs must be positive.')

  async function run(name: string, check: HealthCheck): Promise<HealthResult> {
    const started = performance.now()
    let timer: NodeJS.Timeout | undefined

    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs)
      })
      const status = (await Promise.race([check(), timeout])) ?? 'pass'
      return { name, status, durationMs: performance.now() - started }
    } catch (error) {
      onError(name, error)
      return { name, status: 'fail', durationMs: performance.now() - started }
    } finally {
      clearTimeout(timer)
    }
  }

  const answer = (results: HealthResult[]): HealthAnswer => {
    const status = overallStatus(results.map((r) => r.status))
    const { contentType, body } = format(results, status)
    return { status: status === 'fail' ? 503 : 200, headers: { 'content-type': contentType, 'cache-control': 'no-store' }, body }
  }

  return {
    live: async () => answer([]),
    ready: async () => answer(await Promise.all(Object.entries(checks).map(([name, check]) => run(name, check)))),
  }
}
