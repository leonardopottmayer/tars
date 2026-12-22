import { requireTenant, runWithTenant } from './current-tenant.js'
import { type Tenant, tenant } from './tenant.js'

/**
 * One instance of something per tenant (a database, a client, an outbox), reached through the current tenant: the
 * returned object forwards every property to `create(key)`, called once per tenant. Without a tenant, a property access
 * throws a 400 `Tars.TenantRequired`.
 */
export function forTenant<T extends object>(create: (key: string) => T): T {
  const instances = new Map<string, T>()
  const instance = () => {
    const key = requireTenant().key
    let found = instances.get(key)
    if (!found) instances.set(key, (found = create(key)))
    return found
  }

  return new Proxy({} as T, {
    get(_, property) {
      const target = instance()
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
    has: (_, property) => Reflect.has(instance(), property),
  })
}

/**
 * Runs `work` once per tenant, as that tenant: jobs, and long-lived work such as `outboxRelay(...).start()` (its timers
 * keep the tenant). `concurrency` tenants at a time (default 1); a failure stops the loop and rejects.
 */
export async function forEachTenant(
  tenants: Iterable<Tenant | string> | AsyncIterable<Tenant | string>,
  work: (tenant: Tenant) => unknown,
  { concurrency = 1 }: { concurrency?: number } = {},
): Promise<void> {
  const running = new Set<Promise<unknown>>()
  for await (const item of tenants) {
    const value = typeof item === 'string' ? tenant(item) : item
    const job = runWithTenant(value, async () => work(value)).finally(() => running.delete(job))
    running.add(job)
    if (running.size >= concurrency) await Promise.race(running)
  }

  await Promise.all(running)
}
