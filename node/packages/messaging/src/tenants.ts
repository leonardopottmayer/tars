import { AsyncLocalStorage } from 'node:async_hooks'

export // tars-multitenancy's current tenant, read and set by the shared symbol so this package needs no dependency on it.
const tenants = ((globalThis as Record<symbol, unknown>)[Symbol.for('tars.tenant')] ??= new AsyncLocalStorage()) as AsyncLocalStorage<{
  key: string
  code: string
  properties: Record<string, unknown>
}>
