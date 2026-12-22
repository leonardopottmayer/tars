import { randomUUID } from 'node:crypto'
import { ScimError } from './errors.js'
import { checkFilter } from './filter/check.js'
import { parseFilter } from './filter/parse.js'
import { toGroup, toUser } from './from-json.js'
import type { ScimGroup, ScimResourceKind, ScimUser } from './models.js'
import { applyPatch } from './patch.js'
import { SCHEMAS } from './schemas.js'
import type { ScimStore } from './store.js'
import { groupJson, userJson, type Json } from './to-json.js'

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
