import { singleton, token, type Descriptor, type Token } from '@leonardopottmayer/tars-di'
import type { Cache, CacheOptions } from './cache.js'
import { memoryCache } from './memory.js'
import { type RedisCommandClient, redisCache } from './redis.js'

/** The token of the application's cache. */
export const CACHE: Token<Cache> = token<Cache>('cache')

export const memoryCacheDescriptors = (options?: CacheOptions): Descriptor[] => [singleton(CACHE, () => memoryCache(options))]

/** Registers the cache over the Redis client registered under `client`. */
export const redisCacheDescriptors = (client: Token<RedisCommandClient>, options?: CacheOptions): Descriptor[] => [
  singleton(CACHE, (redis: RedisCommandClient) => redisCache(redis, options), [client]),
]
