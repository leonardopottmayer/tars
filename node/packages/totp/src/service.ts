import { timingSafeEqual } from 'node:crypto'
import type { SecretProtector } from '@leonardopottmayer/tars-data-protection'
import { enrollmentUri, hashRecoveryCode, newRecoveryCode, protectionContext, stepAt } from './codes.js'
import type { TotpEngine } from './engine.js'
import { alreadyEnabled, invalidCode, notEnabled } from './errors.js'
import type { TotpEnrollment, TotpOptions } from './options.js'
import type { TotpCredential, TotpCredentialStore } from './store.js'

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
