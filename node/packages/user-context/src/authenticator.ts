import type { TarsUser } from './user.js'

/** Thrown by an authenticator for a token it refuses; the adapters answer it with a 401 (RFC 6750 `invalid_token`). */
export class InvalidTokenError extends Error {
  override name = 'InvalidTokenError'
}

/**
 * Finds the user of a request from its headers: `undefined` for an anonymous request, `InvalidTokenError` for a token
 * it refuses. `bearer()` is the default; write one to take claims another library verified (with `userFromClaims`).
 */
export type Authenticator = (header: (name: string) => string | null | undefined) => Promise<TarsUser | undefined>
