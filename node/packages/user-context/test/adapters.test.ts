import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import Fastify from 'fastify'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { AUDIENCE, startIssuer } from '../../../test-support/issuer.js'
import { tarsUser as fastifyUser } from '../src/fastify.js'
import { withTarsUser } from '../src/fetch.js'
import { bearer, currentUser } from '../src/index.js'
import { tarsUser } from '../src/node.js'

let issuer: Awaited<ReturnType<typeof startIssuer>>
let authenticate: ReturnType<typeof bearer>
beforeAll(async () => {
  issuer = await startIssuer()
  authenticate = bearer({ issuer: issuer.issuer, audience: AUDIENCE })
})
afterAll(() => issuer.close())

// GET /me answers the current user's id, read after an await (null when anonymous).
const me = async () => {
  await new Promise((r) => setTimeout(r, 1))
  return { id: currentUser()?.id ?? null }
}

async function check(port: number) {
  const get = (authorization?: string) => fetch(`http://localhost:${port}/me`, { headers: authorization ? { authorization } : {} })
  expect(await (await get(`Bearer ${await issuer.sign({ sub: 'u-7' })}`)).json()).toEqual({ id: 'u-7' })
  expect(await (await get()).json()).toEqual({ id: null })
  const refused = await get('Bearer not-a-token')
  expect(refused.status).toBe(401)
  expect(refused.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"')
  expect(refused.headers.get('content-type')).toMatch(/^application\/problem\+json/)
  expect(await refused.json()).toMatchObject({ status: 401, code: 'Tars.Unauthorized', instance: '/me' })
}

const listen = async (server: import('node:http').Server) => {
  await new Promise((r) => server.listen(0, () => r(undefined)))
  return (server.address() as AddressInfo).port
}

it('node middleware (Express)', async () => {
  const app = express()
  app.use(tarsUser(authenticate))
  app.get('/me', async (_req, res) => void res.json(await me()))
  const server = createServer(app)
  try {
    await check(await listen(server))
  } finally {
    server.close()
  }
})

it('fastify', async () => {
  const app = Fastify()
  await app.register(fastifyUser, { authenticate })
  app.get('/me', me)
  await app.listen({ port: 0 })
  try {
    await check((app.server.address() as AddressInfo).port)
  } finally {
    await app.close()
  }
})

it('fetch (Next.js route handlers)', async () => {
  const GET = withTarsUser(async () => Response.json(await me()), authenticate)
  const server = createServer(async (req, res) => {
    const response = await GET(new Request(`http://localhost${req.url}`, { headers: req.headers as Record<string, string> }))
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text())
  })
  try {
    await check(await listen(server))
  } finally {
    server.close()
  }
})
