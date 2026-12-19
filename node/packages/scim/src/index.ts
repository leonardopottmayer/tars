import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Authenticator } from '@leonardopottmayer/tars-user-context'
import { ATTRIBUTES, checkFilter, get, matches, parseFilter, SCHEMAS, ScimError, type ScimAttribute, type ScimFilter, type ScimResourceKind } from './filter.js'
import { applyPatch } from './patch.js'

export { applyPatch } from './patch.js'
export { ATTRIBUTES, checkFilter, matches, parseFilter, SCHEMAS, ScimError, type ScimAttribute, type ScimFilter, type ScimResourceKind } from './filter.js'

export interface ScimReference {
  value: string
  display?: string
}

export interface ScimUser {
  id: string
  externalId?: string
  userName: string
  name?: { givenName?: string; familyName?: string; formatted?: string }
  displayName?: string
  emails: { value: string; type?: string; primary?: boolean }[]
  active: boolean
  enterprise?: { employeeNumber?: string; department?: string; managerId?: string }
  created: Date
  lastModified: Date
}

export interface ScimGroup {
  id: string
  externalId?: string
  displayName: string
  members: ScimReference[]
  created: Date
  lastModified: Date
}

export interface ScimPage<T> {
  totalResults: number
  resources: T[]
}

/**
 * Where the application keeps what a directory provisions. `list` answers a filter already parsed and checked:
 * `matches` evaluates one in memory, and a database store translates at least what directories send
 * (`userName eq`, `externalId eq`, `members[value eq]`).
 */
export interface ScimStore<T> {
  find(id: string): Promise<T | undefined>
  /** The resources matching `filter` (none: all), `count` of them from the 1-based `startIndex`. */
  list(filter: ScimFilter | undefined, startIndex: number, count: number): Promise<ScimPage<T>>
  /**
   * Stores a new resource. `userName` (users) and `displayName` (groups) are unique case-insensitively: the store keeps a
   * unique index and throws `ScimError(409, 'uniqueness')` when it is taken. The service checks first only for a clear
   * error; two racing writes both pass that check.
   */
  create(resource: T): Promise<void>
  /**
   * Stores the new state, its `userName` or `displayName` unique as for `create`. For a user whose `active` turns false,
   * the application ends their sessions and refresh tokens.
   */
  replace(resource: T): Promise<void>
  /** Deletes (or, for a user, only deactivates: the application decides). */
  delete(id: string): Promise<void>
}

type Json = Record<string, unknown>
const strip = <T extends Json>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
const nonEmpty = (o: Json) => (Object.values(o).some((v) => v !== undefined) ? strip(o) : undefined)
const invalidValue = (detail: string) => new ScimError(400, 'invalidValue', detail)
const meta = (resourceType: string, created: Date, lastModified: Date, location?: string) =>
  strip({ resourceType, created: created.toISOString(), lastModified: lastModified.toISOString(), location })

/** The user's SCIM JSON; `groups` are the groups it is a member of. */
export function userJson(user: ScimUser, baseUrl?: string, groups: ScimReference[] = []): Json {
  const e = user.enterprise
  return strip({
    schemas: e ? [SCHEMAS.user, SCHEMAS.enterpriseUser] : [SCHEMAS.user],
    id: user.id,
    externalId: user.externalId,
    userName: user.userName,
    name: user.name && nonEmpty(user.name),
    displayName: user.displayName,
    emails: user.emails.length ? user.emails.map((m) => strip({ value: m.value, type: m.type, primary: m.primary || undefined })) : undefined,
    active: user.active,
    groups: groups.length ? groups.map((g) => strip({ ...g })) : undefined,
    [SCHEMAS.enterpriseUser]: e && strip({ employeeNumber: e.employeeNumber, department: e.department, manager: e.managerId === undefined ? undefined : { value: e.managerId } }),
    meta: meta('User', user.created, user.lastModified, baseUrl && `${baseUrl}/Users/${user.id}`),
  })
}

export function groupJson(group: ScimGroup, baseUrl?: string): Json {
  return strip({
    schemas: [SCHEMAS.group],
    id: group.id,
    externalId: group.externalId,
    displayName: group.displayName,
    members: group.members.length ? group.members.map((m) => strip({ ...m })) : undefined,
    meta: meta('Group', group.created, group.lastModified, baseUrl && `${baseUrl}/Groups/${group.id}`),
  })
}

function text(json: unknown, name: string): string | undefined {
  const v = get(json, name)
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw invalidValue(`${name} is a string.`)
  return v
}

function flag(json: unknown, name: string): boolean | undefined {
  const v = get(json, name)
  if (v === undefined || v === null) return undefined
  if (typeof v === 'boolean') return v
  // Entra sends "True" and "False" as strings for active.
  if (typeof v === 'string' && /^(true|false)$/i.test(v)) return v.toLowerCase() === 'true'
  throw invalidValue(`${name} is a boolean.`)
}

function items(json: unknown, name: string): Json[] {
  const v = get(json, name)
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw invalidValue(`${name} is a list.`)
  return v.map((i) => (i && typeof i === 'object' && !Array.isArray(i) ? (i as Json) : (() => { throw invalidValue(`Every ${name} value is an object.`) })()))
}

const required = (json: unknown, name: string) => text(json, name) || (() => { throw invalidValue(`${name} is required.`) })()

/** A user from a request's JSON. Only the attributes spec/scim.md lists are kept; names are case-insensitive. */
export function toUser(json: unknown, id: string, created: Date, lastModified: Date): ScimUser {
  const name = get(json, 'name')
  const emails = items(json, 'emails').map((e) => strip({ value: text(e, 'value') ?? (() => { throw invalidValue('Every e-mail needs a value.') })(), type: text(e, 'type'), primary: flag(e, 'primary') || undefined }))
  if (emails.filter((e) => e.primary).length > 1) throw invalidValue('At most one e-mail is primary.')
  const extension = get(json, SCHEMAS.enterpriseUser)
  return strip({
    id,
    externalId: text(json, 'externalId'),
    userName: required(json, 'userName'),
    name: name && typeof name === 'object' ? strip({ givenName: text(name, 'givenName'), familyName: text(name, 'familyName'), formatted: text(name, 'formatted') }) : undefined,
    displayName: text(json, 'displayName'),
    emails,
    active: flag(json, 'active') ?? true,
    enterprise: extension && typeof extension === 'object'
      ? strip({ employeeNumber: text(extension, 'employeeNumber'), department: text(extension, 'department'), managerId: text(get(extension, 'manager'), 'value') })
      : undefined,
    created,
    lastModified,
  })
}

export function toGroup(json: unknown, id: string, created: Date, lastModified: Date): ScimGroup {
  return strip({
    id,
    externalId: text(json, 'externalId'),
    displayName: required(json, 'displayName'),
    members: items(json, 'members').map((m) => strip({ value: text(m, 'value') ?? (() => { throw invalidValue('Every member needs a value.') })(), display: text(m, 'display') })),
    created,
    lastModified,
  })
}

/** Stores in memory, for one process, tests and development; filters evaluated with `matches`. */
export function memoryScimStore<T extends ScimUser | ScimGroup>(kind: ScimResourceKind): ScimStore<T> {
  const all = new Map<string, T>()
  const json = (r: T) => (kind === 'user' ? userJson(r as ScimUser) : groupJson(r as ScimGroup))
  const path = kind === 'user' ? 'userName' : 'displayName'
  // No await between the check and the write, so a racing write sees this one.
  const save = async (r: T) => {
    const value = kind === 'user' ? (r as ScimUser).userName : (r as ScimGroup).displayName
    if ([...all.values()].some((o) => o.id !== r.id && matches({ op: 'eq', path, value }, json(o), kind)))
      throw new ScimError(409, 'uniqueness', `${path} is already taken.`)
    all.set(r.id, r)
  }
  return {
    find: async (id) => all.get(id),
    async list(filter, startIndex, count) {
      const hits = [...all.values()].filter((r) => !filter || matches(filter, json(r), kind))
      return { totalResults: hits.length, resources: hits.slice(startIndex - 1, startIndex - 1 + count) }
    },
    create: save,
    replace: save,
    delete: async (id) => void all.delete(id),
  }
}

export const MAX_RESULTS = 1000

/** The SCIM service provider of spec/scim.md over the application's stores: JSON in, JSON out, errors as `ScimError`. */
export function scimService(users: ScimStore<ScimUser>, groups: ScimStore<ScimGroup>, now: () => Date = () => new Date()) {
  const findUser = async (id: string) => (await users.find(id)) ?? (() => { throw new ScimError(404, undefined, `User ${id} not found.`) })()
  const findGroup = async (id: string) => (await groups.find(id)) ?? (() => { throw new ScimError(404, undefined, `Group ${id} not found.`) })()
  // groups is read-only on a user: it comes from the groups' members.
  const userOut = async (user: ScimUser, baseUrl: string) => {
    const memberOf = await groups.list({ op: 'valuePath', path: 'members', filter: { op: 'eq', path: 'value', value: user.id } }, 1, MAX_RESULTS)
    return userJson(user, baseUrl, memberOf.resources.map((g) => ({ value: g.id, display: g.displayName })))
  }
  // A clear error for the common case. Two racing writes both pass this check; the store's unique index refuses the second.
  const unique = async (store: ScimStore<ScimUser | ScimGroup>, path: string, value: string, id: string) => {
    const same = await store.list({ op: 'eq', path, value }, 1, 2)
    if (same.resources.some((r) => r.id !== id)) throw new ScimError(409, 'uniqueness', `${path} is already taken.`)
  }
  const query = (filter: string | undefined, startIndex: number | undefined, count: number | undefined, kind: ScimResourceKind) => {
    const tree = filter === undefined ? undefined : parseFilter(filter)
    if (tree) checkFilter(tree, kind)
    return { tree, start: Math.max(startIndex || 1, 1), take: Math.min(Math.max(count ?? 100, 0), MAX_RESULTS) }
  }
  const list = (total: number, start: number, resources: Json[]) => ({
    schemas: [SCHEMAS.listResponse], totalResults: total, startIndex: start, itemsPerPage: resources.length, Resources: resources,
  })
  const object = (body: unknown) => (body && typeof body === 'object' && !Array.isArray(body) ? (body as Json) : (() => { throw new ScimError(400, 'invalidSyntax', 'The body is a JSON object.') })())
  const saveUser = async (user: ScimUser, baseUrl: string) => {
    await unique(users as ScimStore<ScimUser | ScimGroup>, 'userName', user.userName, user.id)
    await users.replace(user)
    return userOut(user, baseUrl)
  }
  const saveGroup = async (group: ScimGroup, baseUrl: string) => {
    await unique(groups as ScimStore<ScimUser | ScimGroup>, 'displayName', group.displayName, group.id)
    await groups.replace(group)
    return groupJson(group, baseUrl)
  }

  return {
    getUser: async (id: string, baseUrl: string) => userOut(await findUser(id), baseUrl),
    async listUsers(filter: string | undefined, startIndex: number | undefined, count: number | undefined, baseUrl: string) {
      const { tree, start, take } = query(filter, startIndex, count, 'user')
      const page = await users.list(tree, start, take)
      return list(page.totalResults, start, await Promise.all(page.resources.map((u) => userOut(u, baseUrl))))
    },
    async createUser(body: unknown, baseUrl: string) {
      const at = now()
      const user = toUser(object(body), randomUUID(), at, at)
      await unique(users as ScimStore<ScimUser | ScimGroup>, 'userName', user.userName, user.id)
      await users.create(user)
      return userOut(user, baseUrl)
    },
    async replaceUser(id: string, body: unknown, baseUrl: string) {
      const current = await findUser(id)
      return saveUser(toUser(object(body), id, current.created, now()), baseUrl)
    },
    async patchUser(id: string, body: unknown, baseUrl: string) {
      const current = await findUser(id)
      return saveUser(toUser(applyPatch(userJson(current), body, 'user'), id, current.created, now()), baseUrl)
    },
    async deleteUser(id: string) {
      await findUser(id)
      await users.delete(id)
    },
    getGroup: async (id: string, baseUrl: string) => groupJson(await findGroup(id), baseUrl),
    async listGroups(filter: string | undefined, startIndex: number | undefined, count: number | undefined, baseUrl: string) {
      const { tree, start, take } = query(filter, startIndex, count, 'group')
      const page = await groups.list(tree, start, take)
      return list(page.totalResults, start, page.resources.map((g) => groupJson(g, baseUrl)))
    },
    async createGroup(body: unknown, baseUrl: string) {
      const at = now()
      const group = toGroup(object(body), randomUUID(), at, at)
      await unique(groups as ScimStore<ScimUser | ScimGroup>, 'displayName', group.displayName, group.id)
      await groups.create(group)
      return groupJson(group, baseUrl)
    },
    async replaceGroup(id: string, body: unknown, baseUrl: string) {
      const current = await findGroup(id)
      return saveGroup(toGroup(object(body), id, current.created, now()), baseUrl)
    },
    async patchGroup(id: string, body: unknown, baseUrl: string) {
      const current = await findGroup(id)
      return saveGroup(toGroup(applyPatch(groupJson(current), body, 'group'), id, current.created, now()), baseUrl)
    },
    async deleteGroup(id: string) {
      await findGroup(id)
      await groups.delete(id)
    },
  }
}

export type ScimService = ReturnType<typeof scimService>

/** The discovery documents (RFC 7644, section 4). */
export const scimDiscovery = {
  serviceProviderConfig: (baseUrl: string) => ({
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_RESULTS },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [{ type: 'oauthbearertoken', name: 'OAuth Bearer Token', description: 'An access token with the scim scope.' }],
    meta: { resourceType: 'ServiceProviderConfig', location: `${baseUrl}/ServiceProviderConfig` },
  }),
  resourceTypes: (baseUrl: string) =>
    listOf([
      resourceType('User', '/Users', SCHEMAS.user, baseUrl, [{ schema: SCHEMAS.enterpriseUser, required: false }]),
      resourceType('Group', '/Groups', SCHEMAS.group, baseUrl),
    ]),
  schemas: (baseUrl: string) =>
    listOf([
      schema(SCHEMAS.user, 'User', ATTRIBUTES.user, baseUrl),
      schema(SCHEMAS.enterpriseUser, 'EnterpriseUser', ATTRIBUTES.enterpriseUser, baseUrl),
      schema(SCHEMAS.group, 'Group', ATTRIBUTES.group, baseUrl),
    ]),
}

const listOf = (resources: Json[]) => ({ schemas: [SCHEMAS.listResponse], totalResults: resources.length, startIndex: 1, itemsPerPage: resources.length, Resources: resources })
const resourceType = (name: string, endpoint: string, schemaId: string, baseUrl: string, schemaExtensions?: Json[]) =>
  strip({
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: name, name, endpoint, schema: schemaId, schemaExtensions,
    meta: { resourceType: 'ResourceType', location: `${baseUrl}/ResourceTypes/${name}` },
  })
const schema = (id: string, name: string, attributes: ScimAttribute[], baseUrl: string) => ({
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'],
  id,
  name,
  // meta is common to every resource (RFC 7643, section 3.1), not part of a schema.
  attributes: attributes.filter((a) => a.name !== 'meta').map(attribute),
  meta: { resourceType: 'Schema', location: `${baseUrl}/Schemas/${id}` },
})
const attribute = (a: ScimAttribute): Json =>
  strip({
    name: a.name, type: a.type, multiValued: !!a.multiValued, required: !!a.required, caseExact: !!a.caseExact,
    mutability: a.readOnly ? 'readOnly' : 'readWrite', returned: 'default',
    uniqueness: a.name === 'id' ? 'global' : (a.name === 'userName' || a.name === 'displayName') && a.required ? 'server' : 'none',
    subAttributes: a.sub?.map(attribute),
  })

export const SCIM_CONTENT_TYPE = 'application/scim+json'

export interface ScimHandlerOptions {
  /** Who calls: the directory's access token. Default scope required: `scim`. */
  authenticate: Authenticator
  /** Default `/scim/v2`. */
  basePath?: string
  /** The scope a caller needs. Default `scim`. */
  scope?: string
}

/**
 * The SCIM endpoints of spec/scim.md in the `(req, res, next)` shape (Express, `node:http`): requests outside
 * `basePath` go to `next`. Errors are the SCIM error body.
 */
export function scimHandler(service: ScimService, { authenticate, basePath = '/scim/v2', scope = 'scim' }: ScimHandlerOptions) {
  const base = basePath.replace(/\/$/, '')
  return async (req: IncomingMessage, res: ServerResponse, next?: () => void) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return next?.()
    const write = (status: number, body?: unknown) => {
      const location = status === 201 ? (get(get(body, 'meta'), 'location') as string | undefined) : undefined
      res.writeHead(status, body === undefined ? {} : { 'content-type': SCIM_CONTENT_TYPE, ...(location ? { location } : {}) })
      res.end(body === undefined ? undefined : JSON.stringify(body))
    }
    try {
      let user
      try {
        user = await authenticate((name) => [req.headers[name.toLowerCase()]].flat()[0])
      } catch {
        user = undefined
      }
      if (!user) throw new ScimError(401, undefined, 'A bearer token is required.')
      if (!user.scopes.includes(scope)) throw new ScimError(403, undefined, `The token needs the ${scope} scope.`)

      const proto = [req.headers['x-forwarded-proto']].flat()[0] ?? ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http')
      const baseUrl = `${proto}://${req.headers.host}${base}`
      const [, collection, id, extra] = url.pathname.slice(base.length).split('/')
      const q = url.searchParams
      const num = (name: string) => (q.has(name) ? Number(q.get(name)) : undefined)
      const body = async () => {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        try {
          return JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          throw new ScimError(400, 'invalidSyntax', 'The body is not JSON.')
        }
      }
      const resource = collection === 'Users' ? 'User' : collection === 'Groups' ? 'Group' : undefined
      const m = req.method
      if (extra === undefined && resource) {
        const s = service as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
        if (id === undefined && m === 'GET') return write(200, await s[`list${resource}s`]!(q.get('filter') ?? undefined, num('startIndex'), num('count'), baseUrl))
        if (id === undefined && m === 'POST') return write(201, await s[`create${resource}`]!(await body(), baseUrl))
        if (id !== undefined && m === 'GET') return write(200, await s[`get${resource}`]!(id, baseUrl))
        if (id !== undefined && m === 'PUT') return write(200, await s[`replace${resource}`]!(id, await body(), baseUrl))
        if (id !== undefined && m === 'PATCH') return write(200, await s[`patch${resource}`]!(id, await body(), baseUrl))
        if (id !== undefined && m === 'DELETE') return write(204, await s[`delete${resource}`]!(id))
      }
      if (m === 'GET' && id === undefined) {
        if (collection === 'ServiceProviderConfig') return write(200, scimDiscovery.serviceProviderConfig(baseUrl))
        if (collection === 'ResourceTypes') return write(200, scimDiscovery.resourceTypes(baseUrl))
        if (collection === 'Schemas') return write(200, scimDiscovery.schemas(baseUrl))
      }
      throw new ScimError(404, undefined, 'No such SCIM endpoint.')
    } catch (error) {
      if (!(error instanceof ScimError)) throw error
      write(error.status, strip({ schemas: [SCHEMAS.error], status: String(error.status), scimType: error.scimType, detail: error.message }))
    }
  }
}
