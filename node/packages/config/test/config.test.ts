import { expect, it } from 'vitest'
import { z } from 'zod'
import { loadConfig } from '../src/index.js'

const schema = z.object({
  caching: z.object({
    provider: z.enum(['memory', 'redis']),
    defaultTtlSeconds: z.coerce.number().int().positive().default(60),
  }),
})

it('reads sections, converts names and coerces values', () => {
  const config = loadConfig(schema, {
    prefix: 'TARS',
    env: { TARS__CACHING__PROVIDER: 'redis', TARS__CACHING__DEFAULT_TTL_SECONDS: '30', PATH: '/bin', OTHER__X: '1' },
  })
  expect(config).toEqual({ caching: { provider: 'redis', defaultTtlSeconds: 30 } })
})

it('keeps camelCase names as written and applies defaults', () => {
  expect(loadConfig(schema, { env: { caching__provider: 'memory' } })).toEqual({
    caching: { provider: 'memory', defaultTtlSeconds: 60 },
  })
})

it('fails at startup with every problem listed', () => {
  expect(() => loadConfig(schema, { prefix: 'TARS', env: { TARS__CACHING__PROVIDER: 'disk', TARS__CACHING__DEFAULT_TTL_SECONDS: '-1' } }))
    .toThrow(/Invalid configuration \(TARS\)[\s\S]*provider[\s\S]*defaultTtlSeconds/)
})
