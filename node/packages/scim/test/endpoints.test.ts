import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { userFromClaims } from '@leonardopottmayer/tars-user-context'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryScimStore, SCHEMAS, type ScimGroup, scimHandler, scimService, type ScimUser } from '../src/index.js'

let base: string
const server = createServer()

beforeAll(async () => {
  const handler = scimHandler(scimService(memoryScimStore<ScimUser>('user'), memoryScimStore<ScimGroup>('group')), {
    // The directory's token: here just its scopes.
    authenticate: async (header) => {
      const scope = header('authorization')?.replace(/^Bearer /, '')
      return scope ? userFromClaims({ sub: 'entra', client_id: 'entra', scope }) : undefined
    },
  })
  server.on('request', (req, res) => void handler(req, res, () => res.writeHead(404).end()))
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://localhost:${(server.address() as AddressInfo).port}/scim/v2`
})
afterAll(() => server.close())

const call = (method: string, path: string, body?: unknown, token = 'scim') =>
  fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' }, body: body === undefined ? undefined : JSON.stringify(body) })

describe('SCIM endpoints', () => {
  it('provisions a user and a group the way a directory does', async () => {
    const created = await call('POST', '/Users', { schemas: [SCHEMAS.user], userName: 'Ana@Example.com', externalId: 'e-1', active: 'True', nickName: 'ignored' })
    expect(created.status).toBe(201)
    expect(created.headers.get('content-type')).toBe('application/scim+json')
    const user = await created.json() as any
    expect(created.headers.get('location')).toBe(`${base}/Users/${user.id}`)
    expect(user).toMatchObject({ userName: 'Ana@Example.com', active: true, meta: { resourceType: 'User' } })
    expect(user.nickName).toBeUndefined()

    const duplicate = await call('POST', '/Users', { userName: 'ana@example.com' })
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json() as any).toEqual({ schemas: [SCHEMAS.error], status: '409', scimType: 'uniqueness', detail: 'userName is already taken.' })

    const found = await (await call('GET', `/Users?filter=${encodeURIComponent('userName eq "ANA@example.com"')}`)).json() as any
    expect(found).toMatchObject({ totalResults: 1, startIndex: 1, itemsPerPage: 1 })
    expect((await (await call('GET', `/Users?filter=${encodeURIComponent('externalId eq "E-1"')}`)).json() as any).totalResults).toBe(0)

    const group = await (await call('POST', '/Groups', { displayName: 'Engineering' })).json() as any
    const patched = await call('PATCH', `/Groups/${group.id}`, {
      schemas: [SCHEMAS.patchOp], Operations: [{ op: 'Add', path: 'members', value: [{ value: user.id }] }],
    })
    expect((await patched.json() as any).members).toEqual([{ value: user.id }])
    expect((await (await call('GET', `/Users/${user.id}`)).json() as any).groups).toEqual([{ value: group.id, display: 'Engineering' }])

    await call('PATCH', `/Users/${user.id}`, { schemas: [SCHEMAS.patchOp], Operations: [{ op: 'replace', path: 'active', value: false }] })
    expect((await (await call('GET', `/Users/${user.id}`)).json() as any).active).toBe(false)
    expect((await call('DELETE', `/Users/${user.id}`)).status).toBe(204)
    expect((await call('GET', `/Users/${user.id}`)).status).toBe(404)
  })

  it('lets one of two racing creates with the same userName through', async () => {
    const at = new Date()
    const store = memoryScimStore<ScimUser>('user')
    const user = (id: string, userName: string): ScimUser => ({ id, userName, active: true, emails: [], created: at, lastModified: at })
    const results = await Promise.allSettled([store.create(user('a', 'Racer')), store.create(user('b', 'racer'))])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    await store.replace(user('a', 'RACER')) // its own name, in another case
  })

  it('answers bad filters, discovery, and callers without the scim scope', async () => {
    expect(await (await call('GET', `/Users?filter=${encodeURIComponent('nickName eq "a"')}`)).json() as any).toMatchObject({ status: '400', scimType: 'invalidFilter' })
    expect(await (await call('GET', '/ServiceProviderConfig')).json() as any).toMatchObject({ patch: { supported: true }, filter: { supported: true, maxResults: 1000 }, bulk: { supported: false } })
    expect((await (await call('GET', '/Schemas')).json() as any).totalResults).toBe(3)
    expect((await fetch(`${base}/Users`)).status).toBe(401)
    expect((await call('GET', '/Users', undefined, 'openid')).status).toBe(403)
  })
})
