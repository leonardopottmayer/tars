import { type Cache, type CacheBackend, type CacheOptions, createCache } from './cache.js'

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

export const redisCache = (client: RedisCommandClient, options?: CacheOptions): Cache => createCache(redisBackend(client), options)

/** A readiness check for tars-health: a `PING` over the client. */
export const redisCheck =
  (client: RedisCommandClient): (() => Promise<void>) =>
  async () => {
    await client.sendCommand(['PING'])
  }
