import { TarsError } from '@leonardopottmayer/tars-core'

/** The error codes of spec/totp.md. */
export const TotpErrorCodes = {
  NotEnabled: 'Tars.Totp.NotEnabled',
  AlreadyEnabled: 'Tars.Totp.AlreadyEnabled',
  InvalidCode: 'Tars.Totp.InvalidCode',
} as const

export const notEnabled = () =>
  new TarsError('validation', { code: TotpErrorCodes.NotEnabled, detail: 'The user has no authenticator app enrolled.' })
export const alreadyEnabled = () =>
  new TarsError('conflict', { code: TotpErrorCodes.AlreadyEnabled, detail: 'The user already has an authenticator app enabled; disable it first.' })
export const invalidCode = () => new TarsError('unauthorized', { code: TotpErrorCodes.InvalidCode, detail: 'The code is not valid.' })
