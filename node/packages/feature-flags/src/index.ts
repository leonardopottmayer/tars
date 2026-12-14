import { type Cache, memoryCache } from '@leonardopottmayer/tars-caching'
import { TarsError, TarsErrorCodes } from '@leonardopottmayer/tars-core'

/** A flag as declared in code by the module that owns it. */
export interface FeatureFlagDefinition {
  /** Unique key, for example `finances.import`. */
  readonly key: string
  /** The state while no override is stored. Default on. */
  readonly defaultOn?: boolean
  /** Key of the parent flag: a flag is off whenever its parent is off. */
  readonly parent?: string
}

/** Every declared flag, checked when the catalog is built. */
export interface FeatureFlagCatalog {
  readonly definitions: readonly FeatureFlagDefinition[]
  find(key: string): FeatureFlagDefinition | undefined
}

/**
 * Builds the catalog from the flags each module declares, and refuses blank or duplicate keys, unknown parents and
 * parent cycles: a typo stops the application at startup.
 *
 * ```ts
 * featureFlagCatalog(financesFlags, notesFlags)
 * // financesFlags = [{ key: 'finances' }, { key: 'finances.import', parent: 'finances' }]
 * ```
 */
export function featureFlagCatalog(...modules: readonly (readonly FeatureFlagDefinition[])[]): FeatureFlagCatalog {
  const definitions = modules.flat()
  const byKey = new Map<string, FeatureFlagDefinition>()
  for (const d of definitions) {
    if (!d.key?.trim()) throw new TypeError('A feature flag has a blank key.')
    if (byKey.has(d.key)) throw new TypeError(`Feature flag '${d.key}' is declared twice.`)
    byKey.set(d.key, d)
  }
  for (const d of definitions) {
    const seen = new Set([d.key])
    for (let parent = d.parent; parent !== undefined; parent = byKey.get(parent)!.parent) {
      if (!byKey.has(parent)) throw new TypeError(`Feature flag '${d.key}' has an unknown parent '${parent}'.`)
      if (seen.has(parent)) throw new TypeError(`Feature flag '${d.key}' is in a parent cycle.`)
      seen.add(parent)
    }
  }
  return { definitions, find: (key) => byKey.get(key) }
}

/** Reads the overrides an administrator stored. Writing them is the application's job; call `invalidate()` after. */
export interface FeatureFlagStore {
  overrides(): Promise<Record<string, boolean>>
}

/** Overrides in memory, for tests and for applications that switch flags only in code. */
export function memoryFeatureFlagStore(): FeatureFlagStore & { set(key: string, enabled: boolean | undefined): void } {
  const overrides = new Map<string, boolean>()
  return {
    overrides: async () => Object.fromEntries(overrides),
    set: (key, enabled) => void (enabled === undefined ? overrides.delete(key) : overrides.set(key, enabled)),
  }
}

export interface FeatureFlagState {
  readonly definition: FeatureFlagDefinition
  /** The stored override, or `undefined` when the default applies. */
  readonly override: boolean | undefined
  /** The override (or default), with every ancestor on. */
  readonly enabled: boolean
}

export interface FeatureFlagsOptions {
  catalog: FeatureFlagCatalog
  store: FeatureFlagStore
  /** Where the overrides are cached. Default: in this process. A shared cache (Redis) makes `invalidate()` reach every instance. */
  cache?: Cache
  /** How long the overrides stay cached. Default 5 minutes. */
  ttlMs?: number
}

export interface FeatureFlags {
  /** Whether the flag is on. Throws on a key that was never declared: that is a typo, not a disabled feature. */
  isEnabled(key: string): Promise<boolean>
  /** The state of every declared flag, in declaration order. */
  all(): Promise<FeatureFlagState[]>
  /** Goes on, or throws a 404 `Tars.FeatureDisabled` when one of the flags is off. */
  require(...keys: string[]): Promise<void>
  /** Drops the cached overrides: call it after an override is written. */
  invalidate(): Promise<void>
}

const CACHE_KEY = 'feature-flags:overrides'

/**
 * Global switches that turn a module or a capability off for everyone. Per-user rules are authorization's:
 * `authorization({ ..., features: flags.isEnabled })`.
 */
export function featureFlags(options: FeatureFlagsOptions): FeatureFlags {
  const { catalog, store, cache = memoryCache(), ttlMs = 5 * 60_000 } = options
  // ponytail: an invalidate racing a load can cache the old overrides until ttlMs; .NET guards it with a version check.
  const overrides = () => cache.getOrSet(CACHE_KEY, () => store.overrides(), { ttlMs })
  const declared = (key: string) => {
    const definition = catalog.find(key)
    if (!definition) throw new Error(`Feature flag '${key}' is not declared.`)
    return definition
  }
  const resolve = (definition: FeatureFlagDefinition, stored: Record<string, boolean>) => {
    for (let d: FeatureFlagDefinition | undefined = definition; d; d = d.parent === undefined ? undefined : catalog.find(d.parent))
      if (!(Object.hasOwn(stored, d.key) ? stored[d.key] : (d.defaultOn ?? true))) return false
    return true
  }
  const flags: FeatureFlags = {
    isEnabled: async (key) => {
      const definition = declared(key)
      return resolve(definition, await overrides())
    },
    async all() {
      const stored = await overrides()
      return catalog.definitions.map((definition) => ({
        definition,
        override: Object.hasOwn(stored, definition.key) ? stored[definition.key] : undefined,
        enabled: resolve(definition, stored),
      }))
    },
    async require(...keys) {
      for (const key of keys)
        if (!(await flags.isEnabled(key)))
          throw new TarsError('not-found', { code: TarsErrorCodes.FeatureDisabled, detail: `Feature '${key}' is disabled.` })
    },
    invalidate: () => cache.delete(CACHE_KEY),
  }
  return flags
}

/**
 * Middleware in the `(req, res, next)` shape (Express, NestJS middleware, `node:http`): lets the request go on only
 * while the flags are on. tars-http's error handler answers the 404.
 */
export const requireFeature =
  (flags: FeatureFlags, ...keys: string[]) =>
  (_req: unknown, _res: unknown, next: (error?: unknown) => void): void =>
    void flags.require(...keys).then(() => next(), next)

/** Fastify: `{ preHandler: featureHook(flags, 'finances.import') }` on a route. */
export const featureHook =
  (flags: FeatureFlags, ...keys: string[]) =>
  async (): Promise<void> =>
    flags.require(...keys)

/** NestJS: `@UseGuards(featureGuard(flags, 'finances.import'))` on a controller or a route. */
export const featureGuard = (flags: FeatureFlags, ...keys: string[]) => ({
  canActivate: async (): Promise<boolean> => {
    await flags.require(...keys)
    return true
  },
})

/** A Fetch API handler (Next.js) that runs only while the flags are on; wrap it in `withTarsHttp`. */
export const withFeature =
  <A extends unknown[]>(handler: (request: Request, ...rest: A) => Response | Promise<Response>, flags: FeatureFlags, ...keys: string[]) =>
  async (request: Request, ...rest: A): Promise<Response> => {
    await flags.require(...keys)
    return handler(request, ...rest)
  }
