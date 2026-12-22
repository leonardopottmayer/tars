import { type Cache, type CacheBackend, type CacheOptions, createCache } from './cache.js'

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

export const memoryCache = (options?: CacheOptions): Cache => createCache(memoryBackend(), options)
