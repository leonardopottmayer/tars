/**
 * The RFC 6238 arithmetic, implemented by an adapter over a library (or our own): a Base32 secret and the code of a
 * step, with SHA-1 and 6 digits. Everything else (the window, replay, recovery codes, storage) is the service's.
 */
export interface TotpEngine {
  /** A new secret: 20 random bytes in Base32, uppercase, without padding (spec/totp.md). */
  generateSecret(): string
  /** The 6-digit code of `step` (unix seconds / 30) for a Base32 secret. */
  computeCode(secret: string, step: number): string
}
