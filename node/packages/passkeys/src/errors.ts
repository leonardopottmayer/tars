import { TarsError } from '@leonardopottmayer/tars-core'

/** The error codes of spec/passkeys.md. */
export const PasskeyErrorCodes = {
  CeremonyNotFound: 'Tars.Passkey.CeremonyNotFound',
  VerificationFailed: 'Tars.Passkey.VerificationFailed',
  UnknownCredential: 'Tars.Passkey.UnknownCredential',
  CredentialExists: 'Tars.Passkey.CredentialExists',
} as const

export const ceremonyNotFound = () =>
  new TarsError('validation', { code: PasskeyErrorCodes.CeremonyNotFound, detail: 'The passkey ceremony is unknown, already used or expired.' })
export const verificationFailed = (cause?: unknown) =>
  new TarsError('unauthorized', { code: PasskeyErrorCodes.VerificationFailed, detail: 'The passkey response could not be verified.', cause })
export const unknownCredential = () =>
  new TarsError('unauthorized', { code: PasskeyErrorCodes.UnknownCredential, detail: 'The passkey is not registered.' })
export const credentialExists = () =>
  new TarsError('conflict', { code: PasskeyErrorCodes.CredentialExists, detail: 'The passkey is already registered.' })
