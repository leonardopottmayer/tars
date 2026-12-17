import { createHash, randomInt, timingSafeEqual } from 'node:crypto'
import { TarsError } from '@leonardopottmayer/tars-core'
import type { SecretProtector } from '@leonardopottmayer/tars-data-protection'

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

/** A user's TOTP: the secret as protected data, and whether the enrollment was confirmed. */
export interface TotpCredential {
  userId: string
  /** The Base32 secret, encrypted with the context `tars.totp.{userId}`. */
  protectedSecret: string
  /** When the enrollment was confirmed; undefined while pending. */
  confirmedAt?: Date
  /** The step of the last accepted code; undefined before the first. */
  lastUsedStep?: number
}

/** Where the application keeps its users' TOTP secrets and recovery codes. */
export interface TotpCredentialStore {
  find(userId: string): Promise<TotpCredential | undefined>
  /** Inserts or replaces the user's credential. */
  save(credential: TotpCredential): Promise<void>
  /** Removes the user's credential and recovery codes. */
  delete(userId: string): Promise<void>
  /**
   * Records `step` as the last used step only when it is greater than the one recorded, in one atomic operation
   * (`UPDATE ... WHERE last_used_step IS NULL OR last_used_step < $step`); false when it is not, so a replay fails.
   */
  tryRecordStep(userId: string, step: number): Promise<boolean>
  /** Replaces the user's recovery codes with these hashes. */
  replaceRecoveryCodes(userId: string, hashes: string[]): Promise<void>
  /** Marks an unused recovery code as used, atomically; false when there is none with this hash. */
  tryConsumeRecoveryCode(userId: string, hash: string, usedAt: Date): Promise<boolean>
}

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

export interface TotpService {
  /** Starts an enrollment: a new pending secret, and the URI for the QR code. */
  beginEnrollment(userId: string, accountName: string): Promise<TotpEnrollment>
  /** Enables TOTP when `code` verifies, and returns the recovery codes, shown once. */
  confirmEnrollment(userId: string, code: string): Promise<string[]>
  /** Checks a code from the app, or a recovery code, which is consumed. */
  verify(userId: string, code: string): Promise<{ method: 'totp' | 'recovery-code' }>
  /** Issues new recovery codes, discarding the old ones. */
  regenerateRecoveryCodes(userId: string): Promise<string[]>
  /** Whether the user has TOTP enabled (a confirmed enrollment). */
  isEnabled(userId: string): Promise<boolean>
  /** Removes the user's TOTP and recovery codes. */
  disable(userId: string): Promise<void>
}

/** The error codes of spec/totp.md. */
export const TotpErrorCodes = {
  NotEnabled: 'Tars.Totp.NotEnabled',
  AlreadyEnabled: 'Tars.Totp.AlreadyEnabled',
  InvalidCode: 'Tars.Totp.InvalidCode',
} as const

const notEnabled = () =>
  new TarsError('validation', { code: TotpErrorCodes.NotEnabled, detail: 'The user has no authenticator app enrolled.' })
const alreadyEnabled = () =>
  new TarsError('conflict', { code: TotpErrorCodes.AlreadyEnabled, detail: 'The user already has an authenticator app enabled; disable it first.' })
const invalidCode = () => new TarsError('unauthorized', { code: TotpErrorCodes.InvalidCode, detail: 'The code is not valid.' })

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

/**
 * The rules of spec/totp.md that are not the engine's: the pending enrollment, the window of one step each way, no
 * replay, recovery codes, and the secret kept as protected data.
 */
export function totpService(deps: {
  engine: TotpEngine
  credentials: TotpCredentialStore
  protector: SecretProtector
  options: TotpOptions
  now?: () => number
}): TotpService {
  const { engine, credentials, protector, options } = deps
  const now = deps.now ?? Date.now
  const count = options.recoveryCodeCount ?? 10
  if (!options.issuer?.trim() || !Number.isInteger(count) || count < 1 || count > 100)
    throw new Error('Invalid TOTP options: issuer is required and recoveryCodeCount must be between 1 and 100.')

  // The code of the current step or one step either way, then the step recorded atomically: a replay fails there.
  async function acceptTotp(credential: TotpCredential, code: string): Promise<boolean> {
    const given = Buffer.from(code.replace(/\s/g, ''))
    if (!/^\d{6}$/.test(given.toString())) return false
    const secret = protector.unprotect(credential.protectedSecret, protectionContext(credential.userId))
    const current = stepAt(now())
    let matched: number | undefined
    for (let step = current - 1; step <= current + 1; step++)
      if (timingSafeEqual(Buffer.from(engine.computeCode(secret, step)), given)) matched = step
    return (
      matched !== undefined &&
      (credential.lastUsedStep === undefined || matched > credential.lastUsedStep) &&
      (await credentials.tryRecordStep(credential.userId, matched))
    )
  }

  async function issueRecoveryCodes(userId: string): Promise<string[]> {
    const codes = Array.from({ length: count }, newRecoveryCode)
    await credentials.replaceRecoveryCodes(userId, codes.map(hashRecoveryCode))
    return codes
  }

  const isEnabled = async (userId: string) => (await credentials.find(userId))?.confirmedAt !== undefined

  return {
    async beginEnrollment(userId, accountName) {
      if (await isEnabled(userId)) throw alreadyEnabled()
      const secret = engine.generateSecret()
      await credentials.save({ userId, protectedSecret: protector.protect(secret, protectionContext(userId)) })
      return { secret, uri: enrollmentUri(secret, options.issuer, accountName) }
    },

    async confirmEnrollment(userId, code) {
      const pending = await credentials.find(userId)
      if (!pending || pending.confirmedAt) throw notEnabled()
      if (!(await acceptTotp(pending, code))) throw invalidCode()
      const recorded = (await credentials.find(userId)) ?? pending
      await credentials.save({ ...recorded, confirmedAt: new Date(now()) })
      return issueRecoveryCodes(userId)
    },

    async verify(userId, code) {
      const credential = await credentials.find(userId)
      if (!credential?.confirmedAt) throw notEnabled()
      const normalized = code.replace(/\s/g, '')
      if (/^\d{6}$/.test(normalized)) {
        if (await acceptTotp(credential, normalized)) return { method: 'totp' }
        throw invalidCode()
      }
      if (normalized && (await credentials.tryConsumeRecoveryCode(userId, hashRecoveryCode(normalized), new Date(now()))))
        return { method: 'recovery-code' }
      throw invalidCode()
    },

    async regenerateRecoveryCodes(userId) {
      if (!(await isEnabled(userId))) throw notEnabled()
      return issueRecoveryCodes(userId)
    },

    isEnabled,
    disable: (userId) => credentials.delete(userId),
  }
}
