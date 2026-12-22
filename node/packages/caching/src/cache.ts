export interface CacheEntryOptions {
  /** How long the entry lives, in milliseconds. Without it the store's default applies, or the entry never expires. */
  ttlMs?: number
}

/** The cache every family and application uses, whatever the store behind it. */
export interface Cache {
  get<T>(key: string): Promise<T | undefined>
  set<T>(key: string, value: T, options?: CacheEntryOptions): Promise<void>
  /** Stores the value only when the key holds nothing, atomically: of two concurrent calls, one wins. True when stored. */
  setIfAbsent<T>(key: string, value: T, options?: CacheEntryOptions): Promise<boolean>
  /** Adds one to the integer under the key, atomically, and returns the new value: 1 creates it, with the options'
   * expiry; later calls keep that expiry. For counters (a rate limit); `get` reads the count. */
  increment(key: string, options?: CacheEntryOptions): Promise<number>
  delete(key: string): Promise<void>
  has(key: string): Promise<boolean>
  /** Returns the cached value, or runs `factory`, caches its result and returns it. */
  getOrSet<T>(key: string, factory: () => Promise<T>, options?: CacheEntryOptions): Promise<T>
}

/** Where entries live, as strings. A store only moves bytes; the cache builds keys and (de)serializes. */
export interface CacheBackend {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string, ttlMs: number | undefined): Promise<void>
  /** Atomic: stores only when the key is absent (or expired), and says whether it did. */
  setIfAbsent(key: string, value: string, ttlMs: number | undefined): Promise<boolean>
  /** Atomic: adds one to the integer under the key (1 when absent, created with the ttl) and returns it. */
  increment(key: string, ttlMs: number | undefined): Promise<number>
  delete(key: string): Promise<void>
}

export interface CacheOptions {
  /** Prefix of every key, as in .NET (`CachingOptions.KeyPrefix`). Default `tars-cache`. */
  keyPrefix?: string
  /** Between the prefix and the key. Default `:`. */
  keySeparator?: string
  /** Applied when an entry gives no `ttlMs`. Without it such entries never expire. */
  defaultTtlMs?: number
}

/** A cache over any backend. Values are JSON, keys `<prefix><separator><key>`: the same as the .NET packages. */
export function createCache(backend: CacheBackend, options: CacheOptions = {}): Cache {
  const { keyPrefix = 'tars-cache', keySeparator = ':', defaultTtlMs } = options
  const k = (key: string): string => {
    if (!key.trim()) throw new TypeError('Cache key cannot be empty.')
    return `${keyPrefix}${keySeparator}${key}`
  }

  const cache: Cache = {
    async get<T>(key: string) {
      const raw = await backend.get(k(key))
      return raw === undefined ? undefined : (JSON.parse(raw) as T)
    },
    set: (key, value, entry) => backend.set(k(key), JSON.stringify(value), entry?.ttlMs ?? defaultTtlMs),
    setIfAbsent: (key, value, entry) => backend.setIfAbsent(k(key), JSON.stringify(value), entry?.ttlMs ?? defaultTtlMs),
    increment: (key, entry) => backend.increment(k(key), entry?.ttlMs ?? defaultTtlMs),
    delete: (key) => backend.delete(k(key)),
    has: async (key) => (await backend.get(k(key))) !== undefined,
    // ponytail: no single-flight; concurrent misses on one key each run the factory. Add a per-key promise map if a
    // factory turns out expensive under load.
    async getOrSet<T>(key: string, factory: () => Promise<T>, entry?: CacheEntryOptions) {
      const cached = await cache.get<T>(key)
      if (cached !== undefined) return cached
      const value = await factory()
      await cache.set(key, value, entry)
      return value
    },
  }

  return cache
}
