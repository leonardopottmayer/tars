import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { authorization, permissionCatalog } from '@leonardopottmayer/tars-authorization'
import { memoryCache } from '@leonardopottmayer/tars-caching'
import { tarsErrors } from '@leonardopottmayer/tars-http/express'
import { tarsHttp } from '@leonardopottmayer/tars-http/fastify'
import { withTarsHttp } from '@leonardopottmayer/tars-http/fetch'
import { runWithUser, userFromClaims } from '@leonardopottmayer/tars-user-context'
import { OpenFeature } from '@openfeature/server-sdk'
import express from 'express'
import Fastify from 'fastify'
import { beforeAll, describe, expect, it } from 'vitest'
import { featureFlagCatalog, featureFlags, featureGuard, featureHook, memoryFeatureFlagStore, requireFeature, withFeature } from '../src/index.js'

const finances = [
  { key: 'finances' },
  { key: 'finances.import', parent: 'finances' },
  { key: 'finances.open-banking', defaultOn: false, parent: 'finances' },
]

// Each setup gets its own OpenFeature domain, so the global API never mixes two providers.
let domains = 0
async function setup(cache = memoryCache(), store = memoryFeatureFlagStore()) {
  const flags = featureFlags({ catalog: featureFlagCatalog(finances), store, cache })
  const domain = `tars-${domains++}`
  await OpenFeature.setProviderAndWait(domain, flags.provider)
  return { store, flags, client: OpenFeature.getClient(domain) }
}

describe('catalog', () => {
  it.each([
    [[{ key: ' ' }], /blank key/],
    [[{ key: 'a' }, { key: 'a' }], /declared twice/],
    [[{ key: 'a', parent: 'b' }], /unknown parent 'b'/],
    [[{ key: 'a', parent: 'b' }, { key: 'b', parent: 'a' }], /parent cycle/],
    [[{ key: 'a', parent: 'a' }], /parent cycle/],
  ])('refuses %j', (flags, message) => expect(() => featureFlagCatalog(flags)).toThrow(message))

  it('joins the flags of several modules', () => {
    expect(featureFlagCatalog(finances, [{ key: 'notes' }]).definitions.map((d) => d.key)).toEqual([
      'finances',
      'finances.import',
      'finances.open-banking',
      'notes',
    ])
  })
})

describe('featureFlags', () => {
  it('uses the defaults, then the overrides, and a parent turns its children off', async () => {
    const { store, flags, client } = await setup()
    expect(await client.getBooleanDetails('finances.import', false)).toMatchObject({ value: true, reason: 'DEFAULT', variant: 'on' })
    expect(await client.getBooleanDetails('finances.open-banking', true)).toMatchObject({ value: false, reason: 'DEFAULT', variant: 'off' })

    store.set('finances.open-banking', true)
    store.set('finances', false)
    await flags.invalidate()
    expect(await client.getBooleanDetails('finances', true)).toMatchObject({ value: false, reason: 'STATIC', variant: 'off' })
    expect(await client.getBooleanDetails('finances.import', true)).toMatchObject({ value: false, reason: 'DISABLED' })
    expect(await client.getBooleanDetails('finances.open-banking', true)).toMatchObject({ value: false, reason: 'DISABLED' })
    expect(await flags.all()).toEqual([
      { definition: finances[0], override: false, enabled: false },
      { definition: finances[1], override: undefined, enabled: false },
      { definition: finances[2], override: true, enabled: false },
    ])
  })

  it('keeps the overrides cached until invalidate', async () => {
    const { store, flags, client } = await setup()
    expect(await client.getBooleanValue('finances', false)).toBe(true)
    store.set('finances', false)
    expect(await client.getBooleanValue('finances', false)).toBe(true)
    await flags.invalidate()
    expect(await client.getBooleanValue('finances', true)).toBe(false)
  })

  it('reaches every instance through a shared cache', async () => {
    const cache = memoryCache()
    const store = memoryFeatureFlagStore()
    const a = await setup(cache, store)
    const b = await setup(cache, store)
    expect(await b.client.getBooleanValue('finances', false)).toBe(true)
    store.set('finances', false)
    await a.flags.invalidate()
    expect(await b.client.getBooleanValue('finances', true)).toBe(false)
  })

  it("answers the caller's default for an undeclared key or another type", async () => {
    const { client } = await setup()
    expect(await client.getBooleanDetails('finance', true)).toMatchObject({ value: true, errorCode: 'FLAG_NOT_FOUND' })
    expect(await client.getStringDetails('finances', 'x')).toMatchObject({ value: 'x', errorCode: 'TYPE_MISMATCH' })
    expect(await client.getNumberDetails('finances', 7)).toMatchObject({ value: 7, errorCode: 'TYPE_MISMATCH' })
    expect(await client.getObjectDetails('finances', { a: 1 })).toMatchObject({ value: { a: 1 }, errorCode: 'TYPE_MISMATCH' })
  })

  it('plugs into authorization', async () => {
    const { store, flags, client } = await setup()
    const authz = authorization({
      catalog: permissionCatalog((p) => p.module('finances', { feature: 'finances' }).resource('imports', { feature: 'finances.import' }).actions('run')),
      store: { grants: async () => ({ roles: [], allow: ['finances.imports.run'], deny: [] }) },
      features: (key) => client.getBooleanValue(key, false),
    })
    const ana = userFromClaims({ sub: 'ana' })
    await expect(runWithUser(ana, () => authz.authorize(['finances.imports.run']))).resolves.toBeUndefined()
    store.set('finances', false)
    await flags.invalidate()
    await expect(runWithUser(ana, () => authz.authorize(['finances.imports.run']))).rejects.toMatchObject({ code: 'Tars.FeatureDisabled' })
  })
})

describe('adapters', () => {
  let { store, flags, client } = {} as Awaited<ReturnType<typeof setup>>
  beforeAll(async () => {
    ;({ store, flags, client } = await setup())
    store.set('finances.open-banking', true)
  })

  async function check(base: string) {
    expect((await fetch(`${base}/import`)).status).toBe(200)
    const on = await fetch(`${base}/open-banking`)
    expect(on.status).toBe(200)
    store.set('finances.open-banking', false)
    await flags.invalidate()
    try {
      const off = await fetch(`${base}/open-banking`)
      expect(off.status).toBe(404)
      expect(off.headers.get('content-type')).toMatch(/^application\/problem\+json/)
      expect(await off.json()).toMatchObject({ code: 'Tars.FeatureDisabled' })
    } finally {
      store.set('finances.open-banking', true)
      await flags.invalidate()
    }
  }

  it('Express middleware', async () => {
    const app = express()
    app.get('/import', requireFeature(client, 'finances.import'), (_req, res) => void res.json({ ok: true }))
    app.get('/open-banking', requireFeature(client, 'finances', 'finances.open-banking'), (_req, res) => void res.json({ ok: true }))
    app.use(tarsErrors())
    const server = createServer(app).listen(0)
    await new Promise((r) => server.once('listening', r))
    try {
      await check(`http://localhost:${(server.address() as AddressInfo).port}`)
    } finally {
      server.close()
    }
  })

  it('Fastify hook', async () => {
    const app = Fastify()
    await app.register(tarsHttp, {})
    app.get('/import', { preHandler: featureHook(client, 'finances.import') }, async () => ({ ok: true }))
    app.get('/open-banking', { preHandler: featureHook(client, 'finances.open-banking') }, async () => ({ ok: true }))
    await app.listen({ port: 0 })
    try {
      await check(`http://localhost:${(app.server.address() as AddressInfo).port}`)
    } finally {
      await app.close()
    }
  })

  it('Fetch handler (Next.js)', async () => {
    const ok = () => Response.json({ ok: true })
    const routes: Record<string, (request: Request) => Promise<Response>> = {
      '/import': withTarsHttp(withFeature(ok, client, 'finances.import')),
      '/open-banking': withTarsHttp(withFeature(ok, client, 'finances.open-banking')),
    }
    const realFetch = globalThis.fetch
    globalThis.fetch = ((input: string) => routes[input.slice(6)]!(new Request(`http://local${input.slice(6)}`))) as typeof fetch
    try {
      await check('http:/')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('reads an undeclared key as off', async () => {
    await expect(featureGuard(client, 'finance').canActivate()).rejects.toMatchObject({ status: 404 })
  })

  it('NestJS guard', async () => {
    const guard = featureGuard(client, 'finances.open-banking')
    await expect(guard.canActivate()).resolves.toBe(true)
    store.set('finances.open-banking', false)
    await flags.invalidate()
    await expect(guard.canActivate()).rejects.toMatchObject({ status: 404 })
  })
})
