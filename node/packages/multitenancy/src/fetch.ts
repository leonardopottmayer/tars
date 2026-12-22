import { PROBLEM_CONTENT_TYPE, problemFor, TarsError } from '@leonardopottmayer/tars-core'
import { requireTenant, resolveTenant, runWithTenant, type Tenant, type TenantResolution } from './index.js'

/**
 * Wraps a Fetch API handler (a Next.js route handler) so it runs as its request's tenant, inside `withTarsUser` when the
 * token is a source. With `required`, a request without a tenant is answered with a 400 `Tars.TenantRequired`; sources
 * that disagree with a 403 `Tars.TenantMismatch`.
 */
export function withTarsTenant<A extends unknown[]>(
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
  resolution: TenantResolution & { required?: boolean },
): (request: Request, ...rest: A) => Promise<Response> {
  return async (request, ...rest) => {
    let found: Tenant | undefined
    try {
      found = await resolveTenant(resolution, { header: (name) => request.headers.get(name), host: request.headers.get('host') ?? new URL(request.url).host })
      if (!found && resolution.required) runWithTenant(undefined, requireTenant)
    } catch (error) {
      if (!(error instanceof TarsError)) throw error
      const body = problemFor(error, { instance: new URL(request.url).pathname })
      return new Response(JSON.stringify(body), { status: body.status, headers: { 'content-type': PROBLEM_CONTENT_TYPE } })
    }

    return runWithTenant(found, () => handler(request, ...rest))
  }
}
