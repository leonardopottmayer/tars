import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { health, healthBody, type HealthStatus } from '../src/index.js'

const v = vectors<{
  outcomes: { checks: HealthStatus[]; status: HealthStatus; httpStatus: number }[]
  bodies: { results: { name: string; status: HealthStatus; durationMs: number }[]; body: unknown }[]
}>('health')

const quiet = () => {}

describe('spec/conformance/health.json', () => {
  it.each(v.outcomes)('checks $checks answer $status', async (c) => {
    const checks = Object.fromEntries(c.checks.map((s, i) => [`c${i}`, async () => s]))
    const answer = await health({ checks, onError: quiet }).ready()
    expect(answer.status).toBe(c.httpStatus)
    expect(answer.headers).toEqual({ 'content-type': 'application/health+json', 'cache-control': 'no-store' })
    const body = JSON.parse(answer.body) as { status: string; checks: object }
    expect(body.status).toBe(c.status)
    expect(Object.keys(body.checks)).toEqual(Object.keys(checks))
  })
  it.each(v.bodies)('body %#', (c) => expect(healthBody(c.results)).toEqual(c.body))
})

describe('health', () => {
  it('answers liveness without running a check', async () => {
    let ran = false
    const answer = await health({ checks: { db: async () => void (ran = true) } }).live()
    expect([answer.status, answer.body, ran]).toEqual([200, '{"status":"pass","checks":{}}', false])
  })

  it('fails a check that throws or times out, keeping its error out of the body', async () => {
    const errors: string[] = []
    const answer = await health({
      timeoutMs: 50,
      onError: (name) => errors.push(name),
      checks: {
        ok: async () => undefined,
        db: async () => {
          throw new Error('host=secret-db')
        },
        slow: () => new Promise(() => {}),
      },
    }).ready()
    expect(answer.status).toBe(503)
    expect(JSON.parse(answer.body).checks).toMatchObject({ ok: [{ status: 'pass' }], db: [{ status: 'fail' }], slow: [{ status: 'fail' }] })
    expect(answer.body).not.toContain('secret-db')
    expect(errors.sort()).toEqual(['db', 'slow'])
  })

  it('takes another body, keeping the status codes', async () => {
    const answer = await health({ checks: { db: async () => 'fail' }, onError: quiet, format: (_r, status) => ({ contentType: 'text/plain', body: status }) }).ready()
    expect([answer.status, answer.headers['content-type'], answer.body]).toEqual([503, 'text/plain', 'fail'])
  })
})
