import { AsyncLocalStorage } from 'node:async_hooks'
import { TarsError, TarsErrorCodes } from '@leonardopottmayer/tars-core'
import { type Tenant, tenant } from './tenant.js'

// On globalThis, so copies of this package in different bundles (Next.js) share it; tars-messaging and tars-data
// read it by the same symbol, without depending on this package.
const storage = ((globalThis as Record<symbol, unknown>)[Symbol.for('tars.tenant')] ??= new AsyncLocalStorage<Tenant>()) as AsyncLocalStorage<Tenant>

/** Runs `fn` as `tenant` (a key or a `Tenant`); `undefined` runs it without a tenant. */
export function runWithTenant<T>(value: Tenant | string | undefined, fn: () => T): T {
  if (value === undefined) return storage.exit(fn)
  return storage.run(typeof value === 'string' ? tenant(value) : value, fn)
}

/** The tenant of the running request or job, or `undefined`. */
export const currentTenant = (): Tenant | undefined => storage.getStore()

/** The tenant of the running request or job; throws a 400 `Tars.TenantRequired` without one. */
export function requireTenant(): Tenant {
  const current = storage.getStore()
  if (!current) throw new TarsError('validation', { code: TarsErrorCodes.TenantRequired, detail: 'The request names no tenant.' })
  return current
}

/** `X-Tenant-Key` with the current tenant, for an outgoing HTTP call; empty without a tenant. */
export const tenantHeaders = (): Record<string, string> => {
  const current = storage.getStore()
  return current ? { 'x-tenant-key': current.key } : {}
}

/** NestJS: `@UseGuards(tenantGuard)` on a controller or route that needs a tenant (a 400 without one). */
export const tenantGuard = { canActivate: (): boolean => Boolean(requireTenant()) }
