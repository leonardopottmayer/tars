import { memoryCache } from '@leonardopottmayer/tars-caching'
import { TarsError, TarsErrorCodes } from '@leonardopottmayer/tars-core'
import { currentUser } from '@leonardopottmayer/tars-user-context'
import { ApiKeyClaims } from './api-keys.js'
import { isGranted } from './keys.js'
import type { Authorization, AuthorizationOptions } from './options.js'

/**
 * The permission check of spec/permissions.md. A request made with a `listed` API key of the subject does only what
 * the owner holds and the key lists (`ApiKeyClaims`); sessions, `full` keys and checks outside a request pass through.
 */
export function authorization(options: AuthorizationOptions): Authorization {
  const { catalog, store, cache = memoryCache(), ttlMs = 5 * 60_000, features } = options
  if (!features && catalog.definitions.some((d) => d.feature))
    throw new TypeError('A permission declares a feature: pass `features` to tell whether a feature is on.')

  // invalidateAll can't list a shared cache's keys, so entries carry a generation that it moves on.
  // ponytail: an invalidate racing a load can cache the old grants until ttlMs; .NET guards it with a version check.
  const generation = async () => (await cache.get<number>('authz:generation')) ?? 0
  const load = async (subjectId: string): Promise<ReadonlySet<string>> => {
    const key = `authz:${await generation()}:${subjectId}`
    const keys = await cache.getOrSet(
      key,
      async () => {
        const { roles, allow, deny } = await store.grants(subjectId)
        const allowed = [...roles, ...allow]
        return catalog.definitions.map((d) => d.key).filter((k) => isGranted(k, allowed, deny))
      },
      { ttlMs },
    )

    return new Set(keys)
  }

  // The key's list when the running request uses a listed key of this subject.
  const keyList = (subjectId: string): ReadonlySet<string> | undefined => {
    const user = currentUser()
    if (!user || user.id !== subjectId || user.claims[ApiKeyClaims.KeyId] === undefined || user.claims[ApiKeyClaims.Access] === 'full') return undefined
    const listed = user.claims[ApiKeyClaims.Permission]
    return new Set(Array.isArray(listed) ? listed.map(String) : typeof listed === 'string' ? [listed] : [])
  }

  const declared = (permission: string) => {
    const definition = catalog.find(permission)
    if (!definition) throw new Error(`Permission '${permission}' is not declared in the catalog.`)
    return definition
  }

  const authz: Authorization = {
    async has(subjectId, permission) {
      declared(permission)
      const listed = keyList(subjectId)
      return (await load(subjectId)).has(permission) && (!listed || listed.has(permission))
    },
    async effective(subjectId) {
      const effective = await load(subjectId)
      const listed = keyList(subjectId)
      return listed ? new Set([...effective].filter((k) => listed.has(k))) : effective
    },
    async authorize(permissions, subjectId = currentUser()?.id) {
      const keys = typeof permissions === 'string' ? [permissions] : permissions
      for (const key of keys) {
        const feature = declared(key).feature
        if (feature && !(await features!(feature)))
          throw new TarsError('not-found', { code: TarsErrorCodes.FeatureDisabled, detail: `Feature '${feature}' is disabled.` })
      }

      if (subjectId === undefined)
        throw new TarsError('forbidden', { code: TarsErrorCodes.PermissionDenied, detail: 'The request has no subject to authorize.' })

      for (const key of keys)
        if (!(await authz.has(subjectId, key)))
          throw new TarsError('forbidden', { code: TarsErrorCodes.PermissionDenied, detail: `Permission '${key}' is required.` })
    },
    async invalidate(subjectId) {
      await cache.delete(`authz:${await generation()}:${subjectId}`)
    },
    async invalidateAll() {
      await cache.set('authz:generation', (await generation()) + 1)
    },
  }

  return authz
}
