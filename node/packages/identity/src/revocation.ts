import { InvalidTokenError, type Authenticator } from '@leonardopottmayer/tars-user-context'

/** Revoked access tokens and session versions. The application implements it, or uses the memory one. */
export interface RevocationStore {
  /** Revokes a token until it would have expired anyway. */
  revokeJti(jti: string, expiresAt: Date): Promise<void>
  isJtiRevoked(jti: string): Promise<boolean>
  sessionVersion(subject: string): Promise<number>
  /** Raises the session version: every token issued with an older `sv` stops working. */
  incrementSessionVersion(subject: string): Promise<number>
}

/**
 * Wraps an authenticator (`bearer`) so it also refuses a revoked `jti` and an `sv` older than the subject's session
 * version. For the service that issues the tokens; other services rely on the access token's short lifetime.
 */
export const revocationCheck =
  (authenticate: Authenticator, store: RevocationStore): Authenticator =>
  async (header) => {
    const user = await authenticate(header)
    if (!user) return user

    const { jti, sv } = user.claims
    if (typeof jti === 'string' && (await store.isJtiRevoked(jti))) throw new InvalidTokenError('The token was revoked.')
    if (typeof sv === 'number' && sv < (await store.sessionVersion(user.id))) throw new InvalidTokenError('The session was ended.')

    return user
  }
