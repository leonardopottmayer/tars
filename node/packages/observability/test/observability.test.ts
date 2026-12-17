import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runWithContext } from '@leonardopottmayer/tars-context'
import { expect, it } from 'vitest'
import { correlationFields } from '../src/index.js'

it('adds the correlation id to log lines inside a request only', () => {
  expect(correlationFields()).toEqual({})
  expect(runWithContext({ correlationId: 'req-1' }, correlationFields)).toEqual({ 'tars.correlation_id': 'req-1' })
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

it('register: a client span carries no Telegram bot token', () => {
  const register = pathToFileURL(join(import.meta.dirname, '../dist/register.js')).href
  // The token comes from the environment: the process resource lists the command line.
  const script = `import { createServer } from 'node:http'
const server = createServer((_q, r) => r.end('{}')).listen(0)
await new Promise((r) => server.once('listening', r))
await fetch('http://127.0.0.1:' + server.address().port + process.env.BOT_PATH).then((r) => r.text())
server.close()`
  const run = spawnSync(process.execPath, ['--import', register, '--input-type=module', '-e', script], {
    env: {
      ...process.env,
      BOT_PATH: '/bot123456:secret-token/getMe',
      TARS__OBSERVABILITY__INSTRUMENTATIONS: 'undici',
      OTEL_TRACES_EXPORTER: 'console',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_LOGS_EXPORTER: 'none',
    },
    encoding: 'utf8',
  })
  expect(run.stdout).toMatch(/'url.full': 'http:\/\/127.0.0.1:\d+\/bot\*\*\*\/getMe'/)
  expect(run.stdout + run.stderr).not.toContain('secret-token')
})
