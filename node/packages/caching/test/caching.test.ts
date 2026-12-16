import { createClient } from 'redis'
import { describe, expect, it } from 'vitest'
import { createCache, memoryBackend, redisCache, redisCheck, type Cache } from '../src/index.js'

function behavesAsACache(make: () => Cache | Promise<Cache>) {
  it('stores JSON values, deletes them and reports presence', async () => {
    const cache = await make()
    await cache.set('order:1', { total: '149.90', items: 2 })
    expect(await cache.get('order:1')).toEqual({ total: '149.90', items: 2 })
    expect(await cache.has('order:1')).toBe(true)
    await cache.delete('order:1')
    expect(await cache.get('order:1')).toBeUndefined()
    expect(await cache.has('order:1')).toBe(false)
  })

  it('runs the factory only on a miss', async () => {
    const cache = await make()
    await cache.delete('answer')
    let calls = 0
    const factory = async () => ++calls
    expect(await cache.getOrSet('answer', factory)).toBe(1)
    expect(await cache.getOrSet('answer', factory)).toBe(1)
    expect(calls).toBe(1)
  })

  it('stores only when the key is absent, one winner among concurrent calls', async () => {
    const cache = await make()
    await cache.delete('lock')
    const wins = await Promise.all(Array.from({ length: 10 }, (_, i) => cache.setIfAbsent('lock', i, { ttlMs: 60_000 })))
    expect(wins.filter(Boolean)).toHaveLength(1)
    expect(await cache.get('lock')).toBe(wins.indexOf(true))
    expect(await cache.setIfAbsent('lock', 'again')).toBe(false)
    await cache.delete('lock')
    expect(await cache.setIfAbsent('lock', 'free')).toBe(true)
    await cache.delete('lock')
  })

  it('increments atomically, from 1, keeping the expiry of the first call', async () => {
    const cache = await make()
    await cache.delete('hits')
    const counts = await Promise.all(Array.from({ length: 50 }, () => cache.increment('hits', { ttlMs: 60_000 })))
    expect(counts.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))
    expect(await cache.get('hits')).toBe(50)
    await cache.delete('hits')
  })
}

describe('memory', () => {
  behavesAsACache(() => createCache(memoryBackend()))

  it('expires entries and applies the default ttl', async () => {
    let now = 0
    const cache = createCache(memoryBackend(() => now), { defaultTtlMs: 1000 })
    await cache.set('a', 1)
    await cache.set('b', 2, { ttlMs: 5000 })
    now = 1000
    expect(await cache.get('a')).toBeUndefined()
    expect(await cache.get('b')).toBe(2)
    expect(await cache.setIfAbsent('a', 3)).toBe(true)
    expect(await cache.get('a')).toBe(3)
  })

  it("keeps a counter's first expiry, and refuses a key that holds no integer", async () => {
    let now = 0
    const cache = createCache(memoryBackend(() => now))
    expect(await cache.increment('n', { ttlMs: 1000 })).toBe(1)
    now = 900
    expect(await cache.increment('n', { ttlMs: 1000 })).toBe(2)
    now = 1000
    expect(await cache.get('n')).toBeUndefined()
    expect(await cache.increment('n', { ttlMs: 1000 })).toBe(1)
    await cache.set('text', 'abc')
    await expect(cache.increment('text')).rejects.toThrow(/integer/)
  })

  it('prefixes keys like the .NET packages', async () => {
    const backend = memoryBackend()
    await createCache(backend).set('k', 'v')
    expect(await backend.get('tars-cache:k')).toBe('"v"')
  })
})

// Runs against a real Redis when REDIS_URL is set (CI starts one).
describe.skipIf(!process.env.REDIS_URL)('redis', () => {
  const connect = async () => {
    const client = await createClient({ url: process.env.REDIS_URL }).connect()
    clients.push(client)
    return redisCache(client, { keyPrefix: `test-${process.pid}` })
  }
  const clients: { close(): Promise<void> }[] = []
  behavesAsACache(connect)

  it('answers the readiness check', async () => {
    const client = await createClient({ url: process.env.REDIS_URL }).connect()
    clients.push(client)
    await expect(redisCheck(client)()).resolves.toBeUndefined()
  })

  it('expires a counter with its first ttl', async () => {
    const cache = await connect()
    await cache.delete('burst')
    await cache.increment('burst', { ttlMs: 100 })
    await cache.increment('burst', { ttlMs: 100_000 })
    await new Promise((r) => setTimeout(r, 200))
    expect(await cache.get('burst')).toBeUndefined()
  })

  it('lets Redis expire entries', async () => {
    const cache = await connect()
    await cache.set('short', 1, { ttlMs: 50 })
    await new Promise((r) => setTimeout(r, 120))
    expect(await cache.get('short')).toBeUndefined()
    await Promise.all(clients.map((c) => c.close()))
  })
})
