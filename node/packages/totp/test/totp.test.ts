import { describe, expect, it } from 'vitest'
import { otpauthTotpEngine } from '../../totp-otpauth/src/index.js'
import { vectors } from '../../../test-support/conformance.js'
import {
  enrollmentUri,
  hashRecoveryCode,
  protectionContext,
  stepAt,
  type TotpCredential,
  type TotpCredentialStore,
  totpService,
} from '../src/index.js'

const v = vectors<{
  secret: string
  codes: { unix: number; step: number; code: string }[]
  uris: { issuer: string; account: string; uri: string }[]
  now: number
  verify: { reason: string; code: string; lastUsedStep: number | null; step?: number; fails?: true }[]
  recoveryCodes: { input: string; hash: string }[]
}>('totp')

const engine = otpauthTotpEngine()
// Marks a value with its context and refuses another, as the real protector does.
const protector = {
  protect: (plaintext: string, context = '') => `${context}|${plaintext}`,
  unprotect: (value: string, context = '') => {
    if (!value.startsWith(`${context}|`)) throw new Error('wrong context')
    return value.slice(context.length + 1)
  },
}

/** A store that keeps the atomic rules (step, recovery codes) as a database would. */
function memoryStore() {
  const credentials = new Map<string, TotpCredential>()
  const codes = new Map<string, Map<string, Date | undefined>>()
  const store: TotpCredentialStore = {
    find: async (userId) => credentials.get(userId),
    save: async (c) => void credentials.set(c.userId, c),
    delete: async (userId) => void (credentials.delete(userId), codes.delete(userId)),
    async tryRecordStep(userId, step) {
      const c = credentials.get(userId)
      if (!c || (c.lastUsedStep !== undefined && c.lastUsedStep >= step)) return false
      credentials.set(userId, { ...c, lastUsedStep: step })
      return true
    },
    replaceRecoveryCodes: async (userId, hashes) => void codes.set(userId, new Map(hashes.map((h) => [h, undefined]))),
    async tryConsumeRecoveryCode(userId, hash, usedAt) {
      const mine = codes.get(userId)
      if (!mine?.has(hash) || mine.get(hash)) return false
      mine.set(hash, usedAt)
      return true
    },
  }
  return { store, credentials }
}

const setup = (ms: number) => {
  const clock = { ms }
  const { store, credentials } = memoryStore()
  const service = totpService({ engine, credentials: store, protector, options: { issuer: 'Tars' }, now: () => clock.ms })
  return { service, credentials, clock }
}

describe('spec/conformance/totp.json', () => {
  it.each(v.codes)('the code at $unix', ({ unix, step, code }) => {
    expect(stepAt(unix * 1000)).toBe(step)
    expect(engine.computeCode(v.secret, step)).toBe(code)
  })

  it.each(v.uris)('the URI for $account', ({ issuer, account, uri }) => expect(enrollmentUri(v.secret, issuer, account)).toBe(uri))

  it.each(v.verify)('verify: $reason', async ({ code, lastUsedStep, step, fails }) => {
    const { service, credentials } = setup(v.now * 1000)
    credentials.set('u1', {
      userId: 'u1',
      protectedSecret: protector.protect(v.secret, protectionContext('u1')),
      confirmedAt: new Date(0),
      ...(lastUsedStep === null ? {} : { lastUsedStep }),
    })
    if (fails) await expect(service.verify('u1', code)).rejects.toMatchObject({ code: 'Tars.Totp.InvalidCode' })
    else {
      await expect(service.verify('u1', code)).resolves.toEqual({ method: 'totp' })
      expect(credentials.get('u1')!.lastUsedStep).toBe(step)
    }
  })

  it.each(v.recoveryCodes)('the recovery code "$input"', ({ input, hash }) => expect(hashRecoveryCode(input)).toBe(hash))
})

describe('totpService', () => {
  const NOW = 1_800_000_000_000
  const codeAt = (secret: string, ms: number) => engine.computeCode(secret, stepAt(ms))

  it('enrolls, verifies and refuses a replay', async () => {
    const { service, credentials, clock } = setup(NOW)
    const { secret, uri } = await service.beginEnrollment('u1', 'ana@example.com')
    expect(secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(uri).toBe(`otpauth://totp/Tars:ana%40example.com?secret=${secret}&issuer=Tars&algorithm=SHA1&digits=6&period=30`)
    expect(credentials.get('u1')!.protectedSecret).toBe(`tars.totp.u1|${secret}`)

    const codes = await service.confirmEnrollment('u1', codeAt(secret, NOW))
    expect(codes).toHaveLength(10)
    for (const c of codes) expect(c).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/)
    expect(await service.isEnabled('u1')).toBe(true)

    // The code that confirmed the enrollment can't sign in: its step is used.
    await expect(service.verify('u1', codeAt(secret, NOW))).rejects.toMatchObject({ code: 'Tars.Totp.InvalidCode' })
    clock.ms += 30_000
    await expect(service.verify('u1', codeAt(secret, clock.ms))).resolves.toEqual({ method: 'totp' })
    await expect(service.beginEnrollment('u1', 'ana')).rejects.toMatchObject({ code: 'Tars.Totp.AlreadyEnabled' })
  })

  it('takes a recovery code once, and regenerating drops the old ones', async () => {
    const { service } = setup(NOW)
    const { secret } = await service.beginEnrollment('u1', 'ana')
    const codes = await service.confirmEnrollment('u1', codeAt(secret, NOW))

    await expect(service.verify('u1', codes[0]!.toLowerCase())).resolves.toEqual({ method: 'recovery-code' })
    await expect(service.verify('u1', codes[0]!)).rejects.toMatchObject({ code: 'Tars.Totp.InvalidCode' })
    const fresh = await service.regenerateRecoveryCodes('u1')
    await expect(service.verify('u1', codes[1]!)).rejects.toMatchObject({ code: 'Tars.Totp.InvalidCode' })
    await expect(service.verify('u1', fresh[1]!)).resolves.toEqual({ method: 'recovery-code' })
  })

  it('verifies nothing without an enabled TOTP', async () => {
    const { service } = setup(NOW)
    await expect(service.verify('u1', '123456')).rejects.toMatchObject({ code: 'Tars.Totp.NotEnabled' })
    await expect(service.confirmEnrollment('u1', '123456')).rejects.toMatchObject({ code: 'Tars.Totp.NotEnabled' })
    const { secret } = await service.beginEnrollment('u1', 'ana')
    await expect(service.verify('u1', codeAt(secret, NOW))).rejects.toMatchObject({ code: 'Tars.Totp.NotEnabled' })
    await service.confirmEnrollment('u1', codeAt(secret, NOW))
    await service.disable('u1')
    expect(await service.isEnabled('u1')).toBe(false)
    await expect(service.regenerateRecoveryCodes('u1')).rejects.toMatchObject({ code: 'Tars.Totp.NotEnabled' })
  })

  it('refuses bad options at once', () => {
    const { store } = memoryStore()
    expect(() => totpService({ engine, credentials: store, protector, options: { issuer: ' ' } })).toThrow(/issuer/)
  })
})
