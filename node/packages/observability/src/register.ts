/**
 * Zero-code start: `node --import @leonardopottmayer/tars-observability/register app.js`.
 *
 * Instruments the libraries listed in `TARS__OBSERVABILITY__INSTRUMENTATIONS` (comma-separated, default `http,undici`):
 * http, undici, express, fastify, nestjs, redis, pg, pino. Each needs its package installed (see the README). For
 * anything else, write your own file that calls `startObservability`.
 */
import { createRequire } from 'node:module'
import { constants } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Instrumentation } from '@opentelemetry/instrumentation'
import { maskBotTokens, startObservability } from './index.js'

const PACKAGES: Record<string, [string, string]> = {
  http: ['@opentelemetry/instrumentation-http', 'HttpInstrumentation'],
  undici: ['@opentelemetry/instrumentation-undici', 'UndiciInstrumentation'],
  express: ['@opentelemetry/instrumentation-express', 'ExpressInstrumentation'],
  fastify: ['@fastify/otel', 'FastifyOtelInstrumentation'],
  nestjs: ['@opentelemetry/instrumentation-nestjs-core', 'NestInstrumentation'],
  redis: ['@opentelemetry/instrumentation-redis', 'RedisInstrumentation'],
  pg: ['@opentelemetry/instrumentation-pg', 'PgInstrumentation'],
  pino: ['@opentelemetry/instrumentation-pino', 'PinoInstrumentation'],
}

const names = (process.env.TARS__OBSERVABILITY__INSTRUMENTATIONS ?? 'http,undici').split(',').map((n) => n.trim()).filter(Boolean)
const fromApp = createRequire(join(process.cwd(), 'package.json'))
const instrumentations: Instrumentation[] = []
for (const name of names) {
  const entry = PACKAGES[name]
  if (!entry) throw new Error(`TARS__OBSERVABILITY__INSTRUMENTATIONS: unknown "${name}". Known: ${Object.keys(PACKAGES).join(', ')}.`)

  const [pkg, exported] = entry
  // From this package (an installed peer), else from the app's folder (a workspace link sees no peers).
  const module = await import(pkg)
    .catch(() => import(pathToFileURL(fromApp.resolve(pkg)).href))
    .catch(() => {
      throw new Error(`TARS__OBSERVABILITY__INSTRUMENTATIONS lists "${name}": install ${pkg}.`)
    })

  // @fastify/otel registers its plugin on every Fastify instance only when asked to; undici spans must not carry a bot token.
  const config = name === 'fastify' ? { registerOnInitialization: true } : name === 'undici' ? { requestHook: maskBotTokens } : undefined
  instrumentations.push(new module[exported](config))
}

const sdk = startObservability({ instrumentations })

// Sends what is buffered before the process ends.
process.once('beforeExit', () => void sdk.shutdown())
process.once('SIGTERM', () => void sdk.shutdown().finally(() => process.exit(128 + constants.signals.SIGTERM)))
