import type { JWTPayload } from 'jose'

/** The user a request acts for, from the access token's claims (spec/tokens.md). */
export interface TarsUser<C extends object = Record<string, unknown>> {
  /** `sub`: the key for permissions. */
  readonly id: string
  /** `client_id`: the client the token was issued to. */
  readonly clientId: string
  /** `tenant_key`, in multitenant applications. */
  readonly tenantKey?: string
  /** `scope`, split. */
  readonly scopes: readonly string[]
  /** Every claim, the application's own included. */
  readonly claims: JWTPayload & C
}

/** Builds the user from claims already verified: a token's payload, or what another library verified. */
export function userFromClaims<C extends object = Record<string, unknown>>(claims: JWTPayload & C): TarsUser<C> {
  const { sub, client_id, tenant_key, scope } = claims as JWTPayload & Record<string, unknown>
  return {
    id: String(sub),
    clientId: String(client_id),
    ...(typeof tenant_key === 'string' ? { tenantKey: tenant_key } : {}),
    scopes: typeof scope === 'string' ? scope.split(' ').filter(Boolean) : [],
    claims,
  }
}
