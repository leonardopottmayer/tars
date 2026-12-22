/** The account a passkey is created for. `handle` is opaque bytes chosen by the application, never an e-mail. */
export interface PasskeyUser {
  handle: Uint8Array
  name: string
  displayName: string
}

/** An open ceremony: send `optionsJson` to the browser and keep `ceremonyId` for the answer. */
export interface PasskeyCeremony {
  ceremonyId: string
  /** WebAuthn Level 3 options JSON, for `PublicKeyCredential.parse…OptionsFromJSON`. */
  optionsJson: string
}

/** What a ceremony store keeps between the two round trips. */
export interface PasskeyChallenge {
  kind: 'registration' | 'sign-in'
  optionsJson: string
  /** The account being registered; absent for a sign-in. */
  userHandle?: Uint8Array
}

/** A credential the engine verified at registration. `publicKey` is the COSE key. */
export interface PasskeyRegistration {
  credentialId: Uint8Array
  publicKey: Uint8Array
  signCount: number
  transports: string[]
  aaguid?: string
  backupEligible: boolean
  backedUp: boolean
}

/** A sign-in the engine verified. */
export interface PasskeyAssertion {
  credentialId: Uint8Array
  userHandle: Uint8Array
  signCount: number
  backedUp: boolean
}

/** A passkey as the application stores it. */
export interface StoredPasskey extends PasskeyRegistration {
  userHandle: Uint8Array
  /** The user's label for it ("iPhone", "Bitwarden"). */
  name: string
  createdAt: Date
  lastUsedAt?: Date
}

/** Who signed in. Turning it into tokens is the application's job. */
export interface PasskeySignIn {
  userHandle: Uint8Array
  credentialId: Uint8Array
}
