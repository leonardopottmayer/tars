import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { memoryCache } from '@leonardopottmayer/tars-caching'
import { tarsErrors } from '@leonardopottmayer/tars-http/express'
import { tarsHttp } from '@leonardopottmayer/tars-http/fastify'
import { withTarsHttp } from '@leonardopottmayer/tars-http/fetch'
import { runWithUser, userFromClaims } from '@leonardopottmayer/tars-user-context'
import { tarsUser as fastifyUser } from '@leonardopottmayer/tars-user-context/fastify'
import { withTarsUser } from '@leonardopottmayer/tars-user-context/fetch'
import { tarsUser } from '@leonardopottmayer/tars-user-context/node'
import express from 'express'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import {
  ApiKeyClaims,
  authorization,
  type Grants,
  isGranted,
  isValidKey,
  matches,
  permissionCatalog,
  permissionGuard,
  permissionHook,
  requirePermission,
  withPermission,
} from '../src/index.js'

describe('spec conformance', () => {
  const keys = vectors<{ cases: { key: string; valid: boolean }[] }>('permission-keys')
  const grants = vectors<{
    matches: { pattern: string; key: string; covers: boolean }[]
    grants: { roles: string[]; allow: string[]; deny: string[]; expect: Record<string, boolean> }[]
  }>('permission-grants')

  it.each(keys.cases)('key $key', ({ key, valid }) => expect(isValidKey(key)).toBe(valid))
  it.each(grants.matches)('$pattern covers $key', ({ pattern, key, covers }) => expect(matches(pattern, key)).toBe(covers))
  it.each(grants.grants)('grants %#', (c) => {
    for (const [key, granted] of Object.entries(c.expect)) expect(isGranted(key, [...c.roles, ...c.allow], c.deny), key).toBe(granted)
  })
})

const catalog = permissionCatalog((p) =>
  p
    .module('finances')
    .resource('cards')
    .crud()
    .resource('imports', { feature: 'finances.import' })
    .actions('run')
    .module('agenda')
    .resource('tasks')
    .create(),
)

describe('permissionCatalog', () => {
  it('declares keys with their read dependency and feature', () => {
    expect(catalog.definitions.map((d) => d.key)).toEqual([
      'finances.cards.read',
      'finances.cards.create',
      'finances.cards.update',
      'finances.cards.delete',
      'finances.imports.run',
      'agenda.tasks.create',
    ])
    expect(catalog.find('finances.cards.delete')?.requires).toEqual(['finances.cards.read'])
    expect(catalog.find('agenda.tasks.create')?.requires).toEqual([])
    expect(catalog.find('finances.imports.run')?.feature).toBe('finances.import')
  })

  it('refuses invalid and duplicate keys', () => {
    expect(() => permissionCatalog((p) => p.module('a').resource('b').read().read())).toThrow(/twice/)
    expect(() => permissionCatalog((p) => p.module('a').resource('b').actions('x.y'))).toThrow(/module.resource.action/)
    expect(() => permissionCatalog((p) => p.resource('b'))).toThrow(/before any module/)
  })
})

function setup(grants: Record<string, Grants>, enabled = true) {
  const loads: string[] = []
  const authz = authorization({
    catalog,
    cache: memoryCache(),
    store: {
      grants: async (subject) => {
        loads.push(subject)
        return grants[subject] ?? { roles: [], allow: [], deny: [] }
      },
    },
    features: async () => enabled,
  })
  return { authz, loads }
}

describe('authorization', () => {
  const grants = {
    ana: { roles: ['finances.*'], allow: ['agenda.tasks.create'], deny: ['finances.cards.delete'] },
    bia: { roles: ['agenda.*', 'unknown.module.*'], allow: [], deny: [] },
  }

  it('expands grants against the catalog, deny winning, and caches per subject', async () => {
    const { authz, loads } = setup(grants)
    expect([...(await authz.effective('ana'))]).toEqual([
      'finances.cards.read',
      'finances.cards.create',
      'finances.cards.update',
      'finances.imports.run',
      'agenda.tasks.create',
    ])
    expect(await authz.has('ana', 'finances.cards.delete')).toBe(false)
    expect(await authz.has('bia', 'agenda.tasks.create')).toBe(true)
    expect(loads).toEqual(['ana', 'bia'])
    await expect(authz.has('ana', 'finances.cards.archive')).rejects.toThrow(/not declared/)
  })

  it('reloads a subject after invalidate, and everyone after invalidateAll', async () => {
    const live: Record<string, Grants> = { ana: { roles: [], allow: [], deny: [] }, bia: { roles: [], allow: [], deny: [] } }
    const { authz, loads } = setup(live)
    await authz.has('ana', 'agenda.tasks.create')
    await authz.has('bia', 'agenda.tasks.create')
    live.ana = { roles: [], allow: ['agenda.tasks.create'], deny: [] }
    expect(await authz.has('ana', 'agenda.tasks.create')).toBe(false)
    await authz.invalidate('ana')
    expect(await authz.has('ana', 'agenda.tasks.create')).toBe(true)
    live.bia = { roles: ['*'], allow: [], deny: [] }
    await authz.invalidateAll()
    expect(await authz.has('bia', 'agenda.tasks.create')).toBe(true)
    expect(loads).toEqual(['ana', 'bia', 'ana', 'bia'])
  })

  it('invalidates every instance that shares the cache', async () => {
    const cache = memoryCache()
    let roles = ['agenda.*']
    const make = () => authorization({ catalog, cache, store: { grants: async () => ({ roles, allow: [], deny: [] }) }, features: async () => true })
    const [one, two] = [make(), make()]
    expect(await two.has('ana', 'finances.cards.read')).toBe(false)
    roles = ['finances.*']
    await one.invalidateAll()
    expect(await two.has('ana', 'finances.cards.read')).toBe(true)
  })

  it('authorize answers 404 for a disabled feature and 403 without a subject or a permission', async () => {
    const { authz } = setup(grants)
    await expect(runWithUser(user('ana'), () => authz.authorize('finances.cards.read'))).resolves.toBeUndefined()
    await expect(runWithUser(user('ana'), () => authz.authorize(['finances.cards.read', 'finances.cards.delete']))).rejects.toMatchObject({
      status: 403,
      code: 'Tars.PermissionDenied',
    })
    await expect(authz.authorize('finances.cards.read')).rejects.toMatchObject({ status: 403, code: 'Tars.PermissionDenied' })
    await expect(setup(grants, false).authz.authorize('finances.imports.run', 'ana')).rejects.toMatchObject({
      status: 404,
      code: 'Tars.FeatureDisabled',
    })
  })

  it('needs a feature check when a permission declares a feature', () => {
    expect(() => authorization({ catalog, store: { grants: async () => grants.ana } })).toThrow(/features/)
  })

  it('bounds a listed API key to what it lists, for its owner only', async () => {
    const { authz } = setup(grants)
    const listed = user('ana', { [ApiKeyClaims.KeyId]: 'k1', [ApiKeyClaims.Access]: 'listed', [ApiKeyClaims.Permission]: ['finances.cards.read'] })
    const full = user('ana', { [ApiKeyClaims.KeyId]: 'k2', [ApiKeyClaims.Access]: 'full' })
    await runWithUser(listed, async () => {
      expect(await authz.has('ana', 'finances.cards.read')).toBe(true)
      expect(await authz.has('ana', 'finances.cards.update')).toBe(false)
      expect([...(await authz.effective('ana'))]).toEqual(['finances.cards.read'])
      expect(await authz.has('bia', 'agenda.tasks.create')).toBe(true)
    })
    await runWithUser(full, async () => expect(await authz.has('ana', 'finances.cards.update')).toBe(true))
  })
})

const user = (sub: string, claims: Record<string, unknown> = {}) => userFromClaims({ sub, client_id: 'web', ...claims })

// The adapters read the user a header names; tars-http answers the refusal.
const authenticate = async (header: (name: string) => string | null | undefined) => {
  const sub = header('x-user')
  return sub ? user(sub) : undefined
}
const { authz } = setup({ ana: { roles: ['finances.*'], allow: [], deny: [] } })

async function check(base: string) {
  const del = (sub?: string) => fetch(`${base}/cards`, { method: 'DELETE', headers: sub ? { 'x-user': sub } : {} })
  expect((await del('ana')).status).toBe(200)
  const refused = await del('bia')
  expect(refused.status).toBe(403)
  expect(refused.headers.get('content-type')).toMatch(/^application\/problem\+json/)
  expect(await refused.json()).toMatchObject({ code: 'Tars.PermissionDenied' })
}

describe('adapters', () => {
  it('Express middleware', async () => {
    const app = express()
    app.use(tarsUser(authenticate))
    app.delete('/cards', requirePermission(authz, 'finances.cards.delete'), (_req, res) => void res.json({ ok: true }))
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
    await app.register(fastifyUser, { authenticate })
    app.delete('/cards', { preHandler: permissionHook(authz, 'finances.cards.delete') }, async () => ({ ok: true }))
    await app.listen({ port: 0 })
    try {
      await check(`http://localhost:${(app.server.address() as AddressInfo).port}`)
    } finally {
      await app.close()
    }
  })

  it('Fetch handler (Next.js)', async () => {
    const handler = withTarsHttp(withTarsUser(withPermission(() => Response.json({ ok: true }), authz, 'finances.cards.delete'), authenticate))
    const fetchLike = (input: string, init?: RequestInit) => handler(new Request(`http://local${input.slice(4)}`, init))
    const realFetch = globalThis.fetch
    globalThis.fetch = ((input: string, init?: RequestInit) => fetchLike(input, init)) as typeof fetch
    try {
      await check('http:/')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('NestJS guard', async () => {
    const guard = permissionGuard(authz, 'finances.cards.delete')
    await expect(runWithUser(user('ana'), () => guard.canActivate())).resolves.toBe(true)
    await expect(runWithUser(user('bia'), () => guard.canActivate())).rejects.toMatchObject({ status: 403 })
  })
})
