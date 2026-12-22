import { ScimError } from './errors.js'
import { matches } from './filter/match.js'
import type { ScimGroup, ScimResourceKind, ScimUser } from './models.js'
import type { ScimStore } from './store.js'
import { groupJson, userJson } from './to-json.js'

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
