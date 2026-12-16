import 'reflect-metadata'
import type { AddressInfo } from 'node:net'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import express from 'express'
import Fastify from 'fastify'
import { expect, it } from 'vitest'
import { healthRouter } from '../src/express.js'
import { healthRoutes } from '../src/fastify.js'
import { healthHandler } from '../src/fetch.js'
import { health } from '../src/index.js'

// Every adapter serves liveness (200) and readiness with a failing check (503).
const engine = () => health({ checks: { db: async () => 'fail' }, onError: () => {} })

async function check(get: (path: string) => Promise<Response>) {
  const live = await get('/health/live')
  expect(live.status).toBe(200)
  expect(live.headers.get('content-type')).toContain('application/health+json')
  expect(live.headers.get('cache-control')).toBe('no-store')
  expect(await live.json()).toEqual({ status: 'pass', checks: {} })
  const ready = await get('/health/ready')
  expect(ready.status).toBe(503)
  expect(((await ready.json()) as { status: string }).status).toBe('fail')
}

const viaHttp = (port: number) => (path: string) => fetch(`http://localhost:${port}${path}`)

it('express', async () => {
  const server = express().use(healthRouter(engine()))
  const http = server.listen(0)
  try {
    await check(viaHttp((http.address() as AddressInfo).port))
  } finally {
    http.close()
  }
})

it('fastify', async () => {
  const server = Fastify()
  healthRoutes(server, engine())
  await server.listen({ port: 0 })
  try {
    await check(viaHttp((server.server.address() as AddressInfo).port))
  } finally {
    await server.close()
  }
})

it('nest', async () => {
  @Module({})
  class AppModule {}
  const nest = await NestFactory.create(AppModule, { logger: false })
  nest.use(healthRouter(engine()))
  await nest.listen(0)
  try {
    await check(viaHttp((nest.getHttpServer().address() as AddressInfo).port))
  } finally {
    await nest.close()
  }
})

it('fetch', async () => {
  const limits = engine()
  const handlers: Record<string, () => Promise<Response>> = { '/health/live': healthHandler(limits, 'live'), '/health/ready': healthHandler(limits, 'ready') }
  await check((path) => handlers[path]!())
})
