import { createHash, randomInt } from 'node:crypto'

const PERIOD = 30
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
// RFC 3986 unreserved characters stay; everything else is percent-encoded.
const escape = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** The step of an instant: unix seconds / 30, rounded down. */
export const stepAt = (ms: number): number => Math.floor(ms / 1000 / PERIOD)

/** The context a user's secret is encrypted with. */
export const protectionContext = (userId: string): string => `tars.totp.${userId}`

/** The `otpauth://` URI for an authenticator app (Google's Key Uri Format). */
export const enrollmentUri = (secret: string, issuer: string, accountName: string): string =>
  `otpauth://totp/${escape(issuer)}:${escape(accountName)}?secret=${secret}&issuer=${escape(issuer)}&algorithm=SHA1&digits=6&period=${PERIOD}`

/** A recovery code as stored: lowercase hex SHA-256 of its uppercase form without `-` and spaces. */
export const hashRecoveryCode = (code: string): string =>
  createHash('sha256').update(code.replace(/[-\s]/g, '').toUpperCase()).digest('hex')

/** A new recovery code: 10 Base32 characters, shown as `XXXXX-XXXXX`. */
export function newRecoveryCode(): string {
  const chars = Array.from({ length: 10 }, () => BASE32[randomInt(32)])
  return `${chars.slice(0, 5).join('')}-${chars.slice(5).join('')}`
}
