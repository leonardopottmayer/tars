import { forbidden, TarsErrorCodes } from '@leonardopottmayer/tars-core'
import type { TenantRequest, TenantSource } from './sources.js'
import { type Tenant, tenant } from './tenant.js'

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
