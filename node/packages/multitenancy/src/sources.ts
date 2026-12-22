import { currentUser } from '@leonardopottmayer/tars-user-context'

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
