export interface TotpOptions {
  /** The application's name, as authenticator apps show it. */
  issuer: string
  /** How many recovery codes are issued at once. Default 10. */
  recoveryCodeCount?: number
}

/** What the user needs to add the account to an authenticator app. */
export interface TotpEnrollment {
  /** The Base32 secret, to type in when the QR code can't be scanned. Show it once. */
  secret: string
  /** The `otpauth://` URI the QR code holds. */
  uri: string
}
