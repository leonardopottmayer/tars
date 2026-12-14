import { type Cache, memoryCache } from '@leonardopottmayer/tars-caching'
import { TarsError, TarsErrorCodes } from '@leonardopottmayer/tars-core'
import { currentUser } from '@leonardopottmayer/tars-user-context'
import { isGranted, type PermissionCatalog } from './catalog.js'

export * from './catalog.js'

/** What a subject was granted, as patterns (spec/permissions.md). */
export interface Grants {
  /** The patterns of every role the subject holds. */
  roles: readonly string[]
  /** Patterns allowed directly to the subject. */
  allow: readonly string[]
  /** Patterns denied directly to the subject; a deny wins over any allow. */
  deny: readonly string[]
}

/** Reads a subject's grants: the application implements it over its own roles and grants. */
export interface GrantsStore {
  grants(subjectId: string): Promise<Grants>
}

/** Claims of a user authenticated with an API key, besides its owner's `sub` (the same names as .NET). */
export const ApiKeyClaims = {
  /** The key's id: its presence tells a key from a session. */
  KeyId: 'api_key_id',
  /** `full` (the key does what its owner does) or `listed`. */
  Access: 'api_key_access',
  /** The permissions a `listed` key lists, as an array. */
  Permission: 'api_key_permission',
} as const

export interface AuthorizationOptions {
  catalog: PermissionCatalog
  store: GrantsStore
  /**
   * Where effective permissions are cached, per subject. Default: in this process. A shared cache (Redis, from
   * tars-caching) makes `invalidate` and `invalidateAll` reach every instance.
   */
  cache?: Cache
  /** How long a subject's permissions stay cached. Default 5 minutes. */
  ttlMs?: number
  /** Whether a feature flag is on; required when a permission declares a feature. */
  features?: (feature: string) => Promise<boolean>
}

export interface Authorization {
  /** Whether the subject holds the permission. Throws for a key that was never declared. */
  has(subjectId: string, permission: string): Promise<boolean>
  /** The subject's effective permissions: role patterns and allows, minus denies, expanded against the catalog. */
  effective(subjectId: string): Promise<ReadonlySet<string>>
  /**
   * Allows the current user (or `subjectId`) to go on, or throws: a 404 `Tars.FeatureDisabled` when a permission's
   * feature is off, a 403 `Tars.PermissionDenied` when there is no subject or it lacks a permission. Every permission
   * must be held.
   */
  authorize(permissions: string | readonly string[], subjectId?: string): Promise<void>
  /** Drops one subject's cached permissions: call it after their grants change. */
  invalidate(subjectId: string): Promise<void>
  /** Drops every subject's: call it after a role changes. */
  invalidateAll(): Promise<void>
}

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

/**
 * Middleware in the `(req, res, next)` shape (Express, NestJS middleware, `node:http`): lets the request go on only
 * with the permissions. Mount it after `tarsUser`; tars-http's error handler answers the refusal.
 */
export const requirePermission =
  (authz: Authorization, ...permissions: string[]) =>
  (_req: unknown, _res: unknown, next: (error?: unknown) => void): void =>
    void authz.authorize(permissions).then(() => next(), next)

/** Fastify: `{ preHandler: permissionHook(authz, 'finances.cards.delete') }` on a route. */
export const permissionHook =
  (authz: Authorization, ...permissions: string[]) =>
  async (): Promise<void> =>
    authz.authorize(permissions)

/** NestJS: `@UseGuards(permissionGuard(authz, 'finances.cards.delete'))` on a controller or a route. */
export const permissionGuard = (authz: Authorization, ...permissions: string[]) => ({
  canActivate: async (): Promise<boolean> => {
    await authz.authorize(permissions)
    return true
  },
})

/** A Fetch API handler (Next.js) that runs only with the permissions; wrap it in `withTarsHttp` and `withTarsUser`. */
export const withPermission =
  <A extends unknown[]>(handler: (request: Request, ...rest: A) => Response | Promise<Response>, authz: Authorization, ...permissions: string[]) =>
  async (request: Request, ...rest: A): Promise<Response> => {
    await authz.authorize(permissions)
    return handler(request, ...rest)
  }
