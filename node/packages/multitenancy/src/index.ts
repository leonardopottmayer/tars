import { AsyncLocalStorage } from 'node:async_hooks'
import { forbidden, TarsError, TarsErrorCodes } from '@leonardopottmayer/tars-core'
import { currentUser } from '@leonardopottmayer/tars-user-context'

/** The tenant a request or a job acts for. */
export interface Tenant {
  /** The technical key (`acme`): what the token's `tenant_key`, `X-Tenant-Key` and events carry. */
  readonly key: string
  /** Another code for the same tenant; the key when there is none. */
  readonly code: string
  /** Anything else the application keeps about the tenant (plan, region...). */
  readonly properties: Readonly<Record<string, unknown>>
}

export const tenant = (key: string, init: { code?: string; properties?: Record<string, unknown> } = {}): Tenant => ({
  key,
  code: init.code ?? key,
  properties: init.properties ?? {},
})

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

/** What a source reads: the request's headers and its host. */
export interface TenantRequest {
  header(name: string): string | null | undefined
  /** The host, as the request names it (`acme.app.example.com:8080`). */
  readonly host: string | null | undefined
}

/** One place a request names its tenant: the key, or `undefined` when it names none here. */
export type TenantSource = (request: TenantRequest) => string | undefined | Promise<string | undefined>

/** The token's claim (`tenant_key` by default), from tars-user-context's current user: mount after `tarsUser`. */
export const claimSource =
  (claim = 'tenant_key'): TenantSource =>
  () => {
    const value = currentUser()?.claims[claim]
    return typeof value === 'string' && value ? value : undefined
  }

/** A header, `X-Tenant-Key` by default. */
export const headerSource =
  (name = 'x-tenant-key'): TenantSource =>
  (request) =>
    request.header(name)?.trim() || undefined

/**
 * The one label in front of the application's base domain, the host in lowercase and without its port: with
 * `app.example.com`, `acme.app.example.com` is `acme`, and `app.example.com` or `x.acme.app.example.com` names none.
 */
export function subdomainSource(baseDomain: string): TenantSource {
  const suffix = `.${baseDomain.trim().toLowerCase()}`
  return (request) => {
    const host = request.host?.toLowerCase().replace(/:\d+$/, '')
    if (!host?.endsWith(suffix)) return undefined
    const label = host.slice(0, -suffix.length)
    return label && !label.includes('.') ? label : undefined
  }
}

/** Always the same tenant: single-tenant deployments, scripts, tests. */
export const staticSource =
  (key: string): TenantSource =>
  () =>
    key

export interface TenantResolution {
  /** Where the tenant can come from. Every source is read; those that name a tenant must name the same one. */
  sources: readonly TenantSource[]
  /** Builds the tenant from its key, to add its code and properties (from your store). Default: the key alone. */
  load?: (key: string) => Tenant | undefined | Promise<Tenant | undefined>
}

/**
 * The tenant a request names (spec/headers.md): `undefined` when no source names one; throws a 403
 * `Tars.TenantMismatch` when two name different tenants.
 */
export async function resolveTenant({ sources, load }: TenantResolution, request: TenantRequest): Promise<Tenant | undefined> {
  let key: string | undefined
  for (const source of sources) {
    const found = await source(request)
    if (!found) continue
    if (key === undefined) key = found
    else if (found !== key) throw forbidden(TarsErrorCodes.TenantMismatch, 'The request names different tenants.')
  }
  if (key === undefined) return undefined
  return load ? await load(key) : tenant(key)
}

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

/** NestJS: `@UseGuards(tenantGuard)` on a controller or route that needs a tenant (a 400 without one). */
export const tenantGuard = { canActivate: (): boolean => Boolean(requireTenant()) }
