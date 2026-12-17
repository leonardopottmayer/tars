import type { TotpEngine } from '@leonardopottmayer/tars-totp'
import { HOTP, Secret } from 'otpauth'

/** The Tars TOTP engine over otpauth: SHA-1, 6 digits, 30-second steps. */
export const otpauthTotpEngine = (): TotpEngine => ({
  generateSecret: () => new Secret({ size: 20 }).base32.replace(/=+$/, ''),
  // A TOTP code is the HOTP code of the step (RFC 6238, section 4).
  computeCode: (secret, step) => HOTP.generate({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, counter: step }),
})
