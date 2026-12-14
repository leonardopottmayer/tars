import type { AddressInfo } from 'node:net'
import { tarsErrors } from '@leonardopottmayer/tars-http/express'
import { runWithUser, userFromClaims } from '@leonardopottmayer/tars-user-context'
import express from 'express'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { tarsTenant as fastifyTenant, tenantRequiredHook } from '../src/fastify.js'
import { withTarsTenant } from '../src/fetch.js'
import {
  claimSource,
  currentTenant,
  forEachTenant,
  forTenant,
  headerSource,
  requireTenant,
  resolveTenant,
  runWithTenant,
  subdomainSource,
  type TenantRequest,
  tenantHeaders,
} from '../src/index.js'
import { tarsTenant, tenantRequired } from '../src/node.js'

interface Case {
  claim?: string
  header?: string
  host?: string
  expect: { tenant?: string | null; error?: string }
}
const { baseDomain, cases } = vectors<{ baseDomain: string; cases: Case[] }>('tenant-resolution')
const sources = [claimSource(), headerSource(), subdomainSource(baseDomain)]
const request = (headers: Record<string, string> = {}, host?: string): TenantRequest => ({ header: (name) => headers[name.toLowerCase()], host })
const asUser = <T>(tenantKey: string | undefined, fn: () => T) =>
  runWithUser(userFromClaims({ sub: 'u1', client_id: 'app', ...(tenantKey ? { tenant_key: tenantKey } : {}) }), fn)

describe('conformance: tenant resolution', () => {
  it.each(cases)('$claim $header $host', async (c) => {
    const resolving = asUser(c.claim, () => resolveTenant({ sources }, request(c.header === undefined ? {} : { 'x-tenant-key': c.header }, c.host)))
    if (c.expect.error) await expect(resolving).rejects.toMatchObject({ code: c.expect.error, status: 403 })
    else expect((await resolving)?.key ?? null).toBe(c.expect.tenant)
  })
})

describe('the current tenant', () => {
  it('runs as a tenant, requires one, and gives its header', () => {
    expect(currentTenant()).toBeUndefined()
    expect(() => requireTenant()).toThrow(expect.objectContaining({ code: 'Tars.TenantRequired', status: 400 }))
    expect(tenantHeaders()).toEqual({})
    runWithTenant('acme', () => {
      expect(requireTenant()).toEqual({ key: 'acme', code: 'acme', properties: {} })
      expect(tenantHeaders()).toEqual({ 'x-tenant-key': 'acme' })
      runWithTenant(undefined, () => expect(currentTenant()).toBeUndefined())
    })
  })

  it('loads the tenant from its key', async () => {
    const found = await resolveTenant({ sources: [headerSource()], load: (key) => ({ key, code: key.toUpperCase(), properties: { plan: 'pro' } }) }, request({ 'x-tenant-key': 'acme' }))
    expect(found).toEqual({ key: 'acme', code: 'ACME', properties: { plan: 'pro' } })
  })

  it('reaches one instance per tenant, created once', () => {
    const created: string[] = []
    const db = forTenant((key) => {
      created.push(key)
      return { name: `db-${key}`, query() { return this.name } }
    })
    expect(runWithTenant('acme', () => db.query())).toBe('db-acme')
    expect(runWithTenant('globex', () => db.name)).toBe('db-globex')
    expect(runWithTenant('acme', () => 'query' in db)).toBe(true)
    expect(created).toEqual(['acme', 'globex'])
    expect(() => db.query()).toThrow(expect.objectContaining({ code: 'Tars.TenantRequired' }))
  })

  it('runs work per tenant, a few at a time, each as its tenant', async () => {
    let running = 0
    let most = 0
    const seen: string[] = []
    async function* tenants() {
      yield* ['a', 'b', 'c', 'd', 'e']
    }
    await forEachTenant(tenants(), async (t) => {
      most = Math.max(most, ++running)
      await new Promise((r) => setTimeout(r, 5))
      seen.push(`${t.key}:${currentTenant()?.key}`)
      running--
    }, { concurrency: 2 })
    expect(most).toBe(2)
    expect(seen.sort()).toEqual(['a:a', 'b:b', 'c:c', 'd:d', 'e:e'])
    await expect(forEachTenant(['a'], () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
  })
})

describe('adapters', () => {
  it('Express: resolves, refuses a mismatch, requires a tenant', async () => {
    const app = express()
    app.use((req, _res, next) => asUser(req.headers['x-test-claim'] as string | undefined, () => next()))
    app.use(tarsTenant({ sources: [claimSource(), headerSource()] }))
    app.get('/t', (_req, res) => void res.json({ tenant: currentTenant()?.key ?? null }))
    app.get('/required', tenantRequired, (_req, res) => void res.send('ok'))
    app.use(tarsErrors())
    const server = app.listen(0)
    const base = `http://localhost:${(server.address() as AddressInfo).port}`
    try {
      expect(await (await fetch(`${base}/t`, { headers: { 'x-tenant-key': 'acme' } })).json()).toEqual({ tenant: 'acme' })
      const mismatch = await fetch(`${base}/t`, { headers: { 'x-tenant-key': 'globex', 'x-test-claim': 'acme' } })
      expect(mismatch.status).toBe(403)
      expect(mismatch.headers.get('content-type')).toBe('application/problem+json')
      expect(await mismatch.json()).toMatchObject({ code: 'Tars.TenantMismatch', instance: '/t' })
      const required = await fetch(`${base}/required`)
      expect(required.status).toBe(400)
      expect(await required.json()).toMatchObject({ code: 'Tars.TenantRequired' })
    } finally {
      server.close()
    }
  })

  it('Fastify: resolves by subdomain, refuses a mismatch, requires a tenant', async () => {
    const app = Fastify()
    await app.register(fastifyTenant, { sources: [headerSource(), subdomainSource('app.example.com')] })
    app.get('/t', async () => ({ tenant: currentTenant()?.key ?? null }))
    app.get('/required', { preHandler: tenantRequiredHook }, async () => 'ok')
    const t = await app.inject({ url: '/t', headers: { host: 'acme.app.example.com:3000' } })
    expect(t.json()).toEqual({ tenant: 'acme' })
    const mismatch = await app.inject({ url: '/t', headers: { host: 'acme.app.example.com', 'x-tenant-key': 'globex' } })
    expect(mismatch.statusCode).toBe(403)
    expect(mismatch.json()).toMatchObject({ code: 'Tars.TenantMismatch' })
    expect((await app.inject({ url: '/required', headers: { host: 'app.example.com' } })).statusCode).toBe(400)
    await app.close()
  })

  it('Fetch (Next.js): resolves and requires a tenant', async () => {
    const handler = withTarsTenant(() => Response.json({ tenant: currentTenant()?.key }), { sources: [headerSource()], required: true })
    expect(await (await handler(new Request('http://x/t', { headers: { 'x-tenant-key': 'acme' } }))).json()).toEqual({ tenant: 'acme' })
    const none = await handler(new Request('http://x/t'))
    expect(none.status).toBe(400)
    expect(await none.json()).toMatchObject({ code: 'Tars.TenantRequired', instance: '/t' })
  })
})
