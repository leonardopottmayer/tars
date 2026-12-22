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
