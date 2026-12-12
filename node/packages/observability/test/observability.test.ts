import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runWithContext } from '@leonardopottmayer/tars-context'
import { expect, it } from 'vitest'
import { correlationFields } from '../src/index.js'

it('adds the correlation id to log lines inside a request only', () => {
  expect(correlationFields()).toEqual({})
  expect(runWithContext({ correlationId: 'req-1' }, correlationFields)).toEqual({ CorrelationId: 'req-1' })
})

it('register: refuses an unknown instrumentation name, listing the known ones', () => {
  const register = pathToFileURL(join(import.meta.dirname, '../dist/register.js')).href
  const run = spawnSync(process.execPath, ['--import', register, '-e', ''], {
    env: { ...process.env, TARS__OBSERVABILITY__INSTRUMENTATIONS: 'http,mongo', OTEL_SDK_DISABLED: 'true' },
    encoding: 'utf8',
  })
  expect(run.status).not.toBe(0)
  expect(run.stderr).toContain('unknown "mongo". Known: http, undici, express, fastify, nestjs, redis, pg, pino.')
})
