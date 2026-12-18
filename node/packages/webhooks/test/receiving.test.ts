import type { AddressInfo } from 'node:net'
import { memoryCache } from '@leonardopottmayer/tars-caching'
import { tarsErrors } from '@leonardopottmayer/tars-http/express'
import { tarsHttp } from '@leonardopottmayer/tars-http/fastify'
import { withTarsHttp } from '@leonardopottmayer/tars-http/fetch'
import express from 'express'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { httpMessageSigner, httpMessageVerifier } from '../../http-signatures/src/index.js'
import { inMemoryKeyResolver, type SignatureKey, signatureAlgorithmCatalog } from '../../signatures/src/index.js'
import { keepRawBody, webhook } from '../src/express.js'
import { webhookHooks } from '../src/fastify.js'
import { withWebhook } from '../src/fetch.js'
import {
  cacheDuplicateStore,
  type HeaderField,
  httpSignatureWebhookSigner,
  httpSignatureWebhookVerifier,
  standardWebhookSigner,
  standardWebhookVerifier,
  type WebhookReceiver,
  webhookReceiver,
} from '../src/index.js'

const SECRET = 'whsec_MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3'
const HMAC: SignatureKey = { id: 'partner-key', algorithm: 'hmac-sha256', secret: Buffer.from('a shared secret of 32 bytes!!!!!') }
const BODY = '{"type":"orders.order-paid","version":1,"timestamp":"2026-12-17T13:00:00Z","data":{"orderId":"42"}}'
const algorithms = signatureAlgorithmCatalog()

const receiver = (): WebhookReceiver =>
  webhookReceiver({
    sources: { acme: { keys: [SECRET] }, partner: { scheme: 'http-signatures' } },
    duplicates: cacheDuplicateStore(memoryCache()),
    standardVerifier: standardWebhookVerifier(),
    httpSignatureVerifier: httpSignatureWebhookVerifier(httpMessageVerifier({ algorithms, keys: inMemoryKeyResolver([HMAC]) })),
  })

/** The routes every adapter mounts: `/hooks` (acme) answers 204, `/flaky` 503 then 200, `/throws` throws, `/rfc` (partner). */
function app() {
  let runs = 0
  let flaky = 0
  return {
    get runs() {
      return runs
    },
    hooks: () => (runs++, 204),
    flaky: () => (runs++, ++flaky === 1 ? 503 : 200),
    throws: (): number => {
      runs++
      throw new Error('boom')
    },
  }
}

type Post = (path: string, headers: HeaderField[], body?: string) => Promise<{ status: number; code?: string }>

const viaHttp =
  (base: string): Post =>
  async (path, headers, body = BODY) => {
    const response = await fetch(base + path, { method: 'POST', headers: [['content-type', 'application/json'], ...headers], body })
    const text = await response.text()
    return { status: response.status, ...(response.status === 401 && { code: JSON.parse(text).code }) }
  }

/** Runs the same scenario through an adapter. */
async function check(post: Post, base: string, a: ReturnType<typeof app>) {
  const standard = (path: string, id: string, keys = [SECRET], at = new Date()) =>
    standardWebhookSigner().sign({ id, timestamp: at, url: base + path, body: Buffer.from(BODY) }, { keys })

  const id = crypto.randomUUID()
  expect((await post('/hooks', standard('/hooks', id))).status).toBe(204)
  expect((await post('/hooks', standard('/hooks', id))).status).toBe(204)
  expect(a.runs, 'a duplicate does not run again').toBe(1)

  expect(await post('/hooks', standard('/hooks', crypto.randomUUID(), [`whsec_${Buffer.alloc(32).toString('base64')}`]))).toEqual({
    status: 401,
    code: 'Tars.Webhooks.InvalidSignature',
  })
  expect(await post('/hooks', standard('/hooks', crypto.randomUUID(), [SECRET], new Date(Date.now() - 600_000)))).toEqual({
    status: 401,
    code: 'Tars.Webhooks.TimestampOutOfRange',
  })
  expect((await post('/hooks', [])).status).toBe(401)
  expect(a.runs).toBe(1)

  const retried = crypto.randomUUID()
  expect((await post('/flaky', standard('/flaky', retried))).status).toBe(503)
  expect((await post('/flaky', standard('/flaky', retried))).status, 'a failed run gives the id up').toBe(200)
  expect((await post('/flaky', standard('/flaky', retried))).status, 'then it is a duplicate').toBe(204)

  const thrown = crypto.randomUUID()
  expect((await post('/throws', standard('/throws', thrown))).status).toBe(500)
  expect((await post('/throws', standard('/throws', thrown))).status, 'a throwing run gives the id up').toBe(500)

  const signer = httpSignatureWebhookSigner(httpMessageSigner(algorithms))
  const outgoing = { id: crypto.randomUUID(), timestamp: new Date(), url: `${base}/rfc?x=1`, body: Buffer.from(BODY) }
  expect((await post('/rfc?x=1', signer.sign(outgoing, HMAC))).status).toBe(204)
  expect((await post('/rfc?x=2', signer.sign({ ...outgoing, id: crypto.randomUUID() }, HMAC))).status, 'the signature covers the query').toBe(401)
}

describe('receiving', () => {
  it('express', async () => {
    const a = app()
    const r = receiver()
    const server = express()
    server.use(express.json({ verify: keepRawBody }))
    server.post('/hooks', webhook(r, 'acme'), (_req, res) => void res.status(a.hooks()).end())
    server.post('/flaky', webhook(r, 'acme'), (_req, res) => void res.status(a.flaky()).end())
    server.post('/throws', webhook(r, 'acme'), (_req, res) => void res.status(a.throws()).end())
    server.post('/rfc', webhook(r, 'partner'), (_req, res) => void res.status(a.hooks()).end())
    server.use(tarsErrors())
    const http = server.listen(0)
    try {
      const base = `http://localhost:${(http.address() as AddressInfo).port}`
      await check(viaHttp(base), base, a)
    } finally {
      http.close()
    }
  })

  it('fastify', async () => {
    const a = app()
    const r = receiver()
    const server = Fastify()
    await server.register(tarsHttp)
    server.post('/hooks', { ...webhookHooks(r, 'acme') }, async (_req, reply) => reply.code(a.hooks()).send())
    server.post('/flaky', { ...webhookHooks(r, 'acme') }, async (_req, reply) => reply.code(a.flaky()).send())
    server.post('/throws', { ...webhookHooks(r, 'acme') }, async (_req, reply) => reply.code(a.throws()).send())
    server.post('/rfc', { ...webhookHooks(r, 'partner') }, async (_req, reply) => reply.code(a.hooks()).send())
    await server.listen({ port: 0 })
    try {
      const base = `http://localhost:${(server.server.address() as AddressInfo).port}`
      await check(viaHttp(base), base, a)
    } finally {
      await server.close()
    }
  })

  it('fetch', async () => {
    const a = app()
    const r = receiver()
    const base = 'http://localhost'
    const handlers: Record<string, (request: Request) => Promise<Response>> = {
      '/hooks': withTarsHttp(withWebhook(() => new Response(null, { status: a.hooks() }), r, 'acme')),
      '/flaky': withTarsHttp(withWebhook(() => new Response(null, { status: a.flaky() }), r, 'acme')),
      '/throws': withTarsHttp(withWebhook(() => new Response(null, { status: a.throws() }), r, 'acme')),
      '/rfc': withTarsHttp(withWebhook(() => new Response(null, { status: a.hooks() }), r, 'partner')),
    }
    const post: Post = async (path, headers, body = BODY) => {
      const request = new Request(base + path, { method: 'POST', headers: [['content-type', 'application/json'], ...headers], body })
      const response = await handlers[new URL(request.url).pathname]!(request)
      return { status: response.status, ...(response.status === 401 && { code: ((await response.json()) as { code: string }).code }) }
    }
    await check(post, base, a)
  })

  it('trusts only its own keys for an RFC 9421 source that has them', async () => {
    const other: SignatureKey = { id: 'other-key', algorithm: 'hmac-sha256', secret: Buffer.from('another secret, also 32 bytes!!!') }
    const r = webhookReceiver({
      sources: { partner: { scheme: 'http-signatures' }, other: { scheme: 'http-signatures', httpSignatureKeys: inMemoryKeyResolver([other]) } },
      duplicates: cacheDuplicateStore(memoryCache()),
      httpSignatureVerifier: httpSignatureWebhookVerifier(httpMessageVerifier({ algorithms, keys: inMemoryKeyResolver([HMAC]) })),
    })
    const signer = httpSignatureWebhookSigner(httpMessageSigner(algorithms))
    const incoming = (key: SignatureKey) => {
      const url = 'https://app.example.com/hooks'
      const headers: HeaderField[] = [['content-type', 'application/json'], ...signer.sign({ id: crypto.randomUUID(), timestamp: new Date(), url, body: Buffer.from(BODY) }, key)]
      return { method: 'POST', url, headers, body: Buffer.from(BODY) }
    }
    expect((await r.begin('other', incoming(other))).action).toBe('run')
    await expect(r.begin('other', incoming(HMAC)), "the source's keys replace the verifier's").rejects.toMatchObject({ status: 401 })
    await expect(r.begin('partner', incoming(other)), "another source's key is not trusted here").rejects.toMatchObject({ status: 401 })
  })

  it('refuses to start with a source it cannot verify', () => {
    const duplicates = cacheDuplicateStore(memoryCache())
    expect(() => webhookReceiver({ sources: { a: {} }, duplicates, standardVerifier: standardWebhookVerifier() })).toThrow(/needs keys/)
    expect(() => webhookReceiver({ sources: { a: { keys: [SECRET] } }, duplicates })).toThrow(/standardVerifier/)
    expect(() =>
      webhookReceiver({ sources: { a: { keys: [`whpk_${Buffer.alloc(32).toString('base64')}`] } }, duplicates, standardVerifier: standardWebhookVerifier() }),
    ).toThrow(/endpointId/)
    expect(() => webhookReceiver({ sources: { a: { scheme: 'http-signatures' } }, duplicates })).toThrow(/httpSignatureVerifier/)
  })
})
