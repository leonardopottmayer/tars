import 'reflect-metadata'
import type { AddressInfo } from 'node:net'
import { memoryCache } from '@leonardopottmayer/tars-caching'
import { tarsErrors } from '@leonardopottmayer/tars-http/express'
import { tarsHttp } from '@leonardopottmayer/tars-http/fastify'
import { withTarsHttp } from '@leonardopottmayer/tars-http/fetch'
import { TarsExceptionFilter } from '@leonardopottmayer/tars-http/nest'
import { Controller, Get, Module, RequestMethod, type MiddlewareConsumer, type NestModule } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import express from 'express'
import Fastify from 'fastify'
import { expect, it } from 'vitest'
import { rateLimited } from '../src/express.js'
import { rateLimitHook } from '../src/fastify.js'
import { withRateLimit } from '../src/fetch.js'
import { rateLimits } from '../src/index.js'

// Every adapter mounts GET /limited under "default" (2 per 60 s, the clock at 1 000 000 ms) and GET /open under none.
const engine = () => rateLimits({ cache: memoryCache(), policies: { default: { quota: 2, window: 60 } }, now: () => 1_000_000 })

async function check(get: (path: string) => Promise<Response>) {
  for (const a of [1, 0]) {
    const ok = await get('/limited')
    expect(ok.status).toBe(200)
    expect(ok.headers.get('ratelimit-policy')).toBe('"default";q=2;w=60')
    expect(ok.headers.get('ratelimit')).toBe(`"default";a=${a};w=20`)
  }
  const refused = await get('/limited')
  expect(refused.status).toBe(429)
  expect(refused.headers.get('retry-after')).toBe('20')
  expect(refused.headers.get('ratelimit')).toBe('"default";a=0;w=20')
  expect(((await refused.json()) as { code: string }).code).toBe('Tars.RateLimited')

  const open = await get('/open')
  expect(open.status).toBe(200)
  expect(open.headers.get('ratelimit')).toBeNull()
}

const viaHttp = (port: number) => (path: string) => fetch(`http://localhost:${port}${path}`)

it('express', async () => {
  const server = express()
  server.get('/limited', rateLimited(engine(), 'default'), (_req, res) => void res.json({}))
  server.get('/open', (_req, res) => void res.json({}))
  server.use(tarsErrors())
  const http = server.listen(0)
  try {
    await check(viaHttp((http.address() as AddressInfo).port))
  } finally {
    http.close()
  }
})

it('fastify', async () => {
  const server = Fastify()
  await server.register(tarsHttp)
  server.get('/limited', { onRequest: rateLimitHook(engine(), 'default') }, async () => ({}))
  server.get('/open', async () => ({}))
  await server.listen({ port: 0 })
  try {
    await check(viaHttp((server.server.address() as AddressInfo).port))
  } finally {
    await server.close()
  }
})

it('nest', async () => {
  const limits = engine()

  @Controller()
  class AppController {
    @Get('limited') limited() {
      return {}
    }
    @Get('open') open() {
      return {}
    }
  }

  @Module({ controllers: [AppController] })
  class AppModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(rateLimited(limits, 'default')).forRoutes({ path: 'limited', method: RequestMethod.GET })
    }
  }

  const nest = await NestFactory.create(AppModule, { logger: false })
  nest.useGlobalFilters(new TarsExceptionFilter())
  await nest.listen(0)
  try {
    await check(viaHttp((nest.getHttpServer().address() as AddressInfo).port))
  } finally {
    await nest.close()
  }
})

it('fetch', async () => {
  const limits = engine()
  const handlers: Record<string, (request: Request) => Promise<Response>> = {
    '/limited': withTarsHttp(withRateLimit(async () => Response.json({}), limits, 'default')),
    '/open': withTarsHttp(async () => Response.json({})),
  }
  await check((path) => handlers[path]!(new Request(`http://app.test${path}`)))
})
