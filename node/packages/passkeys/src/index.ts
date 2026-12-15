import { randomBytes } from 'node:crypto'
import { TarsError } from '@leonardopottmayer/tars-core'

/** The relying party (spec/passkeys.md). Checked when the service is created. */
export interface PasskeysOptions {
  /** The domain the passkeys belong to (`localhost`, `example.com`). A passkey works only there. */
  rpId: string
  /** The name the device shows. */
  rpName: string
  /** Full origins accepted in responses (`https://example.com`, `http://localhost:5173`). */
  origins: string[]
  /** How long an open ceremony waits for the browser's response, in seconds. Default 300. */
  ceremonyLifetime?: number
  /** The timeout sent to the browser, in seconds. Default 60. */
  timeout?: number
}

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

/**
 * The WebAuthn cryptography and parsing, implemented by an adapter over a library (or our own). Everything else
 * (ceremonies, uniqueness, the owner, the counter, storage) is the service's. Options are WebAuthn Level 3 JSON.
 * The verify methods throw {@link PasskeyVerificationError} when a response is malformed or fails a check.
 */
export interface PasskeyEngine {
  createRegistrationOptions(user: PasskeyUser, excludeCredentialIds: Uint8Array[]): Promise<string>
  verifyRegistration(optionsJson: string, responseJson: string): Promise<PasskeyRegistration>
  createSignInOptions(): Promise<string>
  verifySignIn(optionsJson: string, responseJson: string, credential: StoredPasskey): Promise<PasskeyAssertion>
}

/** Where the application keeps its users' passkeys. */
export interface PasskeyCredentialStore {
  find(credentialId: Uint8Array): Promise<StoredPasskey | undefined>
  list(userHandle: Uint8Array): Promise<StoredPasskey[]>
  add(passkey: StoredPasskey): Promise<void>
  recordUse(credentialId: Uint8Array, signCount: number, backedUp: boolean, usedAt: Date): Promise<void>
}

/** Keeps an open ceremony between its two round trips. */
export interface PasskeyCeremonyStore {
  store(ceremonyId: string, challenge: PasskeyChallenge, expiresAt: Date): Promise<void>
  /** Removes and returns the ceremony; `undefined` when it is unknown, already used or expired. */
  take(ceremonyId: string): Promise<PasskeyChallenge | undefined>
}

/** The two WebAuthn ceremonies, each in two round trips. Failures throw a {@link TarsError} with a `Tars.Passkey.*` code. */
export interface PasskeyService {
  beginRegistration(user: PasskeyUser): Promise<PasskeyCeremony>
  finishRegistration(ceremonyId: string, responseJson: string, name: string): Promise<StoredPasskey>
  beginSignIn(): Promise<PasskeyCeremony>
  finishSignIn(ceremonyId: string, responseJson: string): Promise<PasskeySignIn>
}

/** Thrown by an engine when a response is malformed or fails a WebAuthn check. */
export class PasskeyVerificationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'PasskeyVerificationError'
  }
}

/** The error codes of spec/passkeys.md. */
export const PasskeyErrorCodes = {
  CeremonyNotFound: 'Tars.Passkey.CeremonyNotFound',
  VerificationFailed: 'Tars.Passkey.VerificationFailed',
  UnknownCredential: 'Tars.Passkey.UnknownCredential',
  CredentialExists: 'Tars.Passkey.CredentialExists',
} as const

const ceremonyNotFound = () =>
  new TarsError('validation', { code: PasskeyErrorCodes.CeremonyNotFound, detail: 'The passkey ceremony is unknown, already used or expired.' })
const verificationFailed = (cause?: unknown) =>
  new TarsError('unauthorized', { code: PasskeyErrorCodes.VerificationFailed, detail: 'The passkey response could not be verified.', cause })
const unknownCredential = () =>
  new TarsError('unauthorized', { code: PasskeyErrorCodes.UnknownCredential, detail: 'The passkey is not registered.' })
const credentialExists = () =>
  new TarsError('conflict', { code: PasskeyErrorCodes.CredentialExists, detail: 'The passkey is already registered.' })

/** Refuses bad options at once, so a misconfiguration stops the app at startup. */
export function assertPasskeysOptions(options: PasskeysOptions): void {
  if (!options.rpId?.trim()) throw new TypeError('Passkeys need an rpId.')
  if (!options.rpName?.trim()) throw new TypeError('Passkeys need an rpName.')
  if (!options.origins?.length) throw new TypeError('Passkeys need at least one origin.')
  for (const origin of options.origins) {
    if (!URL.canParse(origin) || !['http:', 'https:'].includes(new URL(origin).protocol))
      throw new TypeError(`The passkey origin '${origin}' is not an absolute http(s) URL.`)
  }
  if ((options.ceremonyLifetime ?? 300) <= 0 || (options.timeout ?? 60) <= 0)
    throw new TypeError('The passkey ceremony lifetime and timeout must be positive.')
}

/** A counter above zero must go up; synced passkeys always send zero, so zero after zero passes. */
export const counterMovedOn = (stored: number, received: number): boolean => (stored === 0 && received === 0) || received > stored

const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b))

/** The credential id of a WebAuthn response JSON (`rawId`, base64url); `undefined` when it has none. */
function credentialIdOf(responseJson: string): Uint8Array | undefined {
  try {
    const rawId = (JSON.parse(responseJson) as { rawId?: unknown }).rawId
    return typeof rawId === 'string' && rawId ? new Uint8Array(Buffer.from(rawId, 'base64url')) : undefined
  } catch {
    return undefined
  }
}

/**
 * The rules of spec/passkeys.md that are not the engine's: single-use, expiring ceremonies; one credential id across
 * all users; the user handle owning the credential; the signature counter.
 */
export function passkeyService(deps: {
  engine: PasskeyEngine
  credentials: PasskeyCredentialStore
  ceremonies: PasskeyCeremonyStore
  options: PasskeysOptions
  now?: () => number
}): PasskeyService {
  const { engine, credentials, ceremonies, options } = deps
  const now = deps.now ?? Date.now
  assertPasskeysOptions(options)

  async function open(challenge: PasskeyChallenge): Promise<PasskeyCeremony> {
    const ceremonyId = randomBytes(32).toString('base64url')
    await ceremonies.store(ceremonyId, challenge, new Date(now() + (options.ceremonyLifetime ?? 300) * 1000))
    return { ceremonyId, optionsJson: challenge.optionsJson }
  }

  async function verify<T>(check: () => Promise<T>): Promise<T> {
    try {
      return await check()
    } catch (e) {
      if (e instanceof PasskeyVerificationError) throw verificationFailed(e)
      throw e
    }
  }

  return {
    async beginRegistration(user) {
      const existing = await credentials.list(user.handle)
      const optionsJson = await engine.createRegistrationOptions(user, existing.map((p) => p.credentialId))
      return open({ kind: 'registration', optionsJson, userHandle: user.handle })
    },

    async finishRegistration(ceremonyId, responseJson, name) {
      const challenge = await ceremonies.take(ceremonyId)
      if (challenge?.kind !== 'registration' || !challenge.userHandle) throw ceremonyNotFound()

      const registration = await verify(() => engine.verifyRegistration(challenge.optionsJson, responseJson))
      if (await credentials.find(registration.credentialId)) throw credentialExists()

      const passkey: StoredPasskey = { ...registration, userHandle: challenge.userHandle, name, createdAt: new Date(now()) }
      await credentials.add(passkey)
      return passkey
    },

    beginSignIn: async () => open({ kind: 'sign-in', optionsJson: await engine.createSignInOptions() }),

    async finishSignIn(ceremonyId, responseJson) {
      const challenge = await ceremonies.take(ceremonyId)
      if (challenge?.kind !== 'sign-in') throw ceremonyNotFound()

      const credentialId = credentialIdOf(responseJson)
      if (!credentialId) throw verificationFailed()
      const stored = await credentials.find(credentialId)
      if (!stored) throw unknownCredential()

      const assertion = await verify(() => engine.verifySignIn(challenge.optionsJson, responseJson, stored))
      if (!sameBytes(assertion.userHandle, stored.userHandle) || !counterMovedOn(stored.signCount, assertion.signCount))
        throw verificationFailed()

      await credentials.recordUse(stored.credentialId, assertion.signCount, assertion.backedUp, new Date(now()))
      return { userHandle: stored.userHandle, credentialId: stored.credentialId }
    },
  }
}

/**
 * Ceremonies in process memory: fine for one instance, where a restart only means trying again. Several instances
 * need a shared store. Expired ceremonies are dropped as new ones come in.
 */
export function memoryPasskeyCeremonyStore(now: () => number = Date.now): PasskeyCeremonyStore {
  const open = new Map<string, { challenge: PasskeyChallenge; expiresAt: number }>()
  return {
    async store(ceremonyId, challenge, expiresAt) {
      for (const [id, entry] of open) if (entry.expiresAt <= now()) open.delete(id)
      open.set(ceremonyId, { challenge, expiresAt: expiresAt.getTime() })
    },
    async take(ceremonyId) {
      const entry = open.get(ceremonyId)
      open.delete(ceremonyId)
      return entry && entry.expiresAt > now() ? entry.challenge : undefined
    },
  }
}
