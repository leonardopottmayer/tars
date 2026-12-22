import type { PasskeyChallenge, StoredPasskey } from './models.js'

/** Where the application keeps its users' passkeys. */
export interface PasskeyCredentialStore {
  find(credentialId: Uint8Array): Promise<StoredPasskey | undefined>
  list(userHandle: Uint8Array): Promise<StoredPasskey[]>
  add(passkey: StoredPasskey): Promise<void>
  recordUse(credentialId: Uint8Array, signCount: number, backedUp: boolean, usedAt: Date): Promise<void>
}

/** Keeps an open ceremony between its two round trips. */
export interface PasskeyCeremonyStore {
  store(ceremonyId: string, challenge: PasskeyChallenge, expiresAt: Date): Promise<void>
  /** Removes and returns the ceremony; `undefined` when it is unknown, already used or expired. */
  take(ceremonyId: string): Promise<PasskeyChallenge | undefined>
}
