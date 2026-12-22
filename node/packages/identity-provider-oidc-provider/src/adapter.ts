import type { Adapter, AdapterPayload } from 'oidc-provider'

/** panva's adapter, plus what consent revocation needs. */
export interface TarsAdapter extends Adapter {
  /** Revokes everything issued to the client for the user: grants, codes, tokens. */
  revokeByAccountAndClient(accountId: string, clientId: string): Promise<void>
  /** Stores the entry unless a live one has its id. Atomic: of racing callers, one gets `true`. */
  insertOnce(id: string, payload: AdapterPayload, expiresIn: number): Promise<boolean>
  /** Whether a live entry of this model, not revoked, belongs to the user and the client. */
  existsFor(accountId: string, clientId: string): Promise<boolean>
  /** Deletes every expired entry, of every model. */
  prune(): Promise<void>
}
