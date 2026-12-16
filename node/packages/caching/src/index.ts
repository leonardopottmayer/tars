import { singleton, token, type Descriptor, type Token } from '@leonardopottmayer/tars-di'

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

/** In-process store: a `Map` with expiry checked on read. For one instance, tests and development. */
export function memoryBackend(now: () => number = Date.now): CacheBackend {
  const entries = new Map<string, { value: string; expiresAt: number }>()
  const read = (key: string) => {
    const entry = entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= now()) {
      entries.delete(key)
      return undefined
    }
    return entry.value
  }
  const write = (key: string, value: string, ttlMs: number | undefined) =>
    void entries.set(key, { value, expiresAt: ttlMs === undefined ? Infinity : now() + ttlMs })
  return {
    get: async (key) => read(key),
    set: async (key, value, ttlMs) => write(key, value, ttlMs),
    // Atomic because the check and the write run with no await between them.
    async setIfAbsent(key, value, ttlMs) {
      if (read(key) !== undefined) return false
      write(key, value, ttlMs)
      return true
    },
    async increment(key, ttlMs) {
      const current = read(key)
      if (current === undefined) {
        write(key, '1', ttlMs)
        return 1
      }
      const next = Number(current) + 1
      if (!Number.isSafeInteger(next)) throw new TypeError(`Cache key '${key}' does not hold an integer.`)
      entries.set(key, { value: String(next), expiresAt: entries.get(key)!.expiresAt })
      return next
    },
    async delete(key) {
      entries.delete(key)
    },
  }
}

/** The one method the Redis store needs: `sendCommand` of the `redis` package (node-redis 4 and later). */
export interface RedisCommandClient {
  sendCommand(args: string[]): Promise<unknown>
}

/** Redis store over a connected client the application owns (and closes). */
export function redisBackend(client: RedisCommandClient): CacheBackend {
  return {
    async get(key) {
      const value = await client.sendCommand(['GET', key])
      return value == null ? undefined : String(value)
    },
    async set(key, value, ttlMs) {
      await client.sendCommand(ttlMs === undefined ? ['SET', key, value] : ['SET', key, value, 'PX', String(Math.max(1, ttlMs))])
    },
    async setIfAbsent(key, value, ttlMs) {
      const args = ['SET', key, value, 'NX', ...(ttlMs === undefined ? [] : ['PX', String(Math.max(1, ttlMs))])]
      return (await client.sendCommand(args)) != null
    },
    // INCR and the expiry of a new counter in one step: a counter must never be left without its expiry.
    async increment(key, ttlMs) {
      const script = "local n = redis.call('INCR', KEYS[1]) if n == 1 and ARGV[1] ~= '' then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return n"
      return Number(await client.sendCommand(['EVAL', script, '1', key, ttlMs === undefined ? '' : String(Math.max(1, ttlMs))]))
    },
    async delete(key) {
      await client.sendCommand(['DEL', key])
    },
  }
}

export const memoryCache = (options?: CacheOptions): Cache => createCache(memoryBackend(), options)
export const redisCache = (client: RedisCommandClient, options?: CacheOptions): Cache => createCache(redisBackend(client), options)

/** A readiness check for tars-health: a `PING` over the client. */
export const redisCheck =
  (client: RedisCommandClient): (() => Promise<void>) =>
  async () => {
    await client.sendCommand(['PING'])
  }

/** The token of the application's cache. */
export const CACHE: Token<Cache> = token<Cache>('cache')

export const memoryCacheDescriptors = (options?: CacheOptions): Descriptor[] => [singleton(CACHE, () => memoryCache(options))]

/** Registers the cache over the Redis client registered under `client`. */
export const redisCacheDescriptors = (client: Token<RedisCommandClient>, options?: CacheOptions): Descriptor[] => [
  singleton(CACHE, (redis: RedisCommandClient) => redisCache(redis, options), [client]),
]
