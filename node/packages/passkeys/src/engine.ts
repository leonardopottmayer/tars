import type { PasskeyAssertion, PasskeyRegistration, PasskeyUser, StoredPasskey } from './models.js'

/**
 * The WebAuthn cryptography and parsing, implemented by an adapter over a library (or our own). Everything else
 * (ceremonies, uniqueness, the owner, the counter, storage) is the service's. Options are WebAuthn Level 3 JSON.
 * The verify methods throw {@link PasskeyVerificationError} when a response is malformed or fails a check.
 */
export interface PasskeyEngine {
  createRegistrationOptions(user: PasskeyUser, excludeCredentialIds: Uint8Array[]): Promise<string>
  verifyRegistration(optionsJson: string, responseJson: string): Promise<PasskeyRegistration>
  createSignInOptions(): Promise<string>
  verifySignIn(optionsJson: string, responseJson: string, credential: StoredPasskey): Promise<PasskeyAssertion>
}

/** Thrown by an engine when a response is malformed or fails a WebAuthn check. */
export class PasskeyVerificationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'PasskeyVerificationError'
  }
}
