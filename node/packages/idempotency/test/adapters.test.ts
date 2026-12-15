import 'reflect-metadata'
import type { AddressInfo } from 'node:net'
import { memoryCache } from '@leonardopottmayer/tars-caching'
import { tarsErrors } from '@leonardopottmayer/tars-http/express'
import { tarsHttp } from '@leonardopottmayer/tars-http/fastify'
import { withTarsHttp } from '@leonardopottmayer/tars-http/fetch'
import { TarsExceptionFilter } from '@leonardopottmayer/tars-http/nest'
import { Controller, HttpCode, Module, Post, Res, RequestMethod, type MiddlewareConsumer, type NestModule } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import express, { type Response as ExpressResponse } from 'express'
import Fastify from 'fastify'
import { it } from 'vitest'
import { withIdempotency } from '../src/fetch.js'
import { idempotent, keepRawBody } from '../src/express.js'
import { idempotencyHooks } from '../src/fastify.js'
import { idempotency } from '../src/index.js'
import { checkAdapter, routes, viaHttp } from './scenario.js'

it('express', async () => {
  const app = routes()
  const engine = idempotency({ cache: memoryCache() })
  const server = express()
  server.use(express.json({ verify: keepRawBody }))
  const created = (res: ExpressResponse, body: unknown) => res.status(201).location('/orders/1').json(body)
  server.post('/orders', idempotent(engine), (_req, res) => created(res, app.order()))
  server.post('/optional', idempotent(engine, { required: false }), (_req, res) => created(res, app.order()))
  server.post('/slow', idempotent(engine), async (_req, res) => created(res, await app.slow()))
  server.post('/flaky', idempotent(engine), (_req, res) => void res.status(app.flaky() ? 200 : 503).json({}))
  server.use(tarsErrors())
  const http = server.listen(0)
  try {
    await checkAdapter(viaHttp(`http://localhost:${(http.address() as AddressInfo).port}`), app)
  } finally {
    http.close()
  }
})

it('fastify', async () => {
  const app = routes()
  const engine = idempotency({ cache: memoryCache() })
  const server = Fastify()
  await server.register(tarsHttp)
  const hooks = idempotencyHooks(engine)
  server.post('/orders', { ...hooks }, async (_req, reply) => reply.code(201).header('location', '/orders/1').send(app.order()))
  server.post('/optional', { ...idempotencyHooks(engine, { required: false }) }, async (_req, reply) => reply.code(201).send(app.order()))
  server.post('/slow', { ...hooks }, async (_req, reply) => reply.code(201).header('location', '/orders/1').send(await app.slow()))
  server.post('/flaky', { ...hooks }, async (_req, reply) => reply.code(app.flaky() ? 200 : 503).send({}))
  await server.listen({ port: 0 })
  try {
    await checkAdapter(viaHttp(`http://localhost:${(server.server.address() as AddressInfo).port}`), app)
  } finally {
    await server.close()
  }
})

it('nest', async () => {
  const app = routes()
  const engine = idempotency({ cache: memoryCache() })

  @Controller()
  class OrdersController {
    @Post('orders') @HttpCode(201) order(@Res({ passthrough: true }) res: ExpressResponse) {
      res.location('/orders/1')
      return app.order()
    }
    @Post('optional') @HttpCode(201) optional() {
      return app.order()
    }
    @Post('slow') @HttpCode(201) async slow(@Res({ passthrough: true }) res: ExpressResponse) {
      res.location('/orders/1')
      return app.slow()
    }
    @Post('flaky') flaky(@Res({ passthrough: true }) res: ExpressResponse) {
      res.status(app.flaky() ? 200 : 503)
      return {}
    }
  }

  @Module({ controllers: [OrdersController] })
  class AppModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(idempotent(engine)).forRoutes({ path: 'orders', method: RequestMethod.POST }, { path: 'slow', method: RequestMethod.POST }, { path: 'flaky', method: RequestMethod.POST })
      consumer.apply(idempotent(engine, { required: false })).forRoutes({ path: 'optional', method: RequestMethod.POST })
    }
  }

  const nest = await NestFactory.create(AppModule, { logger: false, rawBody: true })
  nest.useGlobalFilters(new TarsExceptionFilter())
  await nest.listen(0)
  try {
    await checkAdapter(viaHttp(`http://localhost:${(nest.getHttpServer().address() as AddressInfo).port}`), app)
  } finally {
    await nest.close()
  }
})

it('fetch', async () => {
  const app = routes()
  const engine = idempotency({ cache: memoryCache() })
  const created = (body: unknown) => Response.json(body, { status: 201, headers: { location: '/orders/1' } })
  const handlers: Record<string, (request: Request) => Promise<Response>> = {
    '/orders': withTarsHttp(withIdempotency(async () => created(app.order()), engine)),
    '/optional': withTarsHttp(withIdempotency(async () => created(app.order()), engine, { required: false })),
    '/slow': withTarsHttp(withIdempotency(async () => created(await app.slow()), engine)),
    '/flaky': withTarsHttp(withIdempotency(async () => Response.json({}, { status: app.flaky() ? 200 : 503 }), engine)),
  }
  await checkAdapter(async (path, { key, body }) => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (key !== undefined) headers.set('idempotency-key', key)
    return handlers[path]!(new Request(`http://app.test${path}`, { method: 'POST', body, headers }))
  }, app)
})
