import { randomBytes } from 'node:crypto'
import { counterMovedOn, credentialIdOf, sameBytes } from './checks.js'
import { type PasskeyEngine, PasskeyVerificationError } from './engine.js'
import { ceremonyNotFound, credentialExists, unknownCredential, verificationFailed } from './errors.js'
import type { PasskeyCeremony, PasskeyChallenge, PasskeySignIn, PasskeyUser, StoredPasskey } from './models.js'
import { assertPasskeysOptions, type PasskeysOptions } from './options.js'
import type { PasskeyCeremonyStore, PasskeyCredentialStore } from './stores.js'

/** The two WebAuthn ceremonies, each in two round trips. Failures throw a {@link TarsError} with a `Tars.Passkey.*` code. */
export interface PasskeyService {
  beginRegistration(user: PasskeyUser): Promise<PasskeyCeremony>
  finishRegistration(ceremonyId: string, responseJson: string, name: string): Promise<StoredPasskey>
  beginSignIn(): Promise<PasskeyCeremony>
  finishSignIn(ceremonyId: string, responseJson: string): Promise<PasskeySignIn>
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
