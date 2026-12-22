import {
  assertPasskeysOptions,
  type PasskeyEngine,
  type PasskeysOptions,
  PasskeyVerificationError,
} from '@leonardopottmayer/tars-passkeys'
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'

const NO_AAGUID = '00000000-0000-0000-0000-000000000000'
const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

function parse<T>(json: string): T {
  try {
    return JSON.parse(json) as T
  } catch (cause) {
    throw new PasskeyVerificationError('The response is not valid WebAuthn JSON.', { cause })
  }
}

/** Library failures (a bad origin, a bad signature, a malformed response) become verification errors. */
async function verify<T>(check: () => Promise<T>): Promise<T> {
  try {
    return await check()
  } catch (cause) {
    if (cause instanceof PasskeyVerificationError) throw cause
    throw new PasskeyVerificationError(cause instanceof Error ? cause.message : 'The passkey response was refused.', { cause })
  }
}

/**
 * {@link PasskeyEngine} over SimpleWebAuthn. It does only the WebAuthn checks (origin, RP ID, challenge, type, user
 * verification, signature); tars-passkeys' service keeps the other rules.
 */
export function simpleWebAuthnPasskeyEngine(options: PasskeysOptions): PasskeyEngine {
  assertPasskeysOptions(options)
  const timeout = (options.timeout ?? 60) * 1000
  const expected = (optionsJson: string) => ({
    expectedChallenge: parse<{ challenge: string }>(optionsJson).challenge,
    expectedOrigin: options.origins,
    expectedRPID: options.rpId,
    requireUserVerification: true,
  })

  return {
    async createRegistrationOptions(user, excludeCredentialIds) {
      const created = await generateRegistrationOptions({
        rpName: options.rpName,
        rpID: options.rpId,
        userID: new Uint8Array(user.handle),
        userName: user.name,
        userDisplayName: user.displayName,
        timeout,
        attestationType: 'none',
        excludeCredentials: excludeCredentialIds.map((id) => ({ id: b64u(id) })),
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      })
      return JSON.stringify(created)
    },

    async verifyRegistration(optionsJson, responseJson) {
      const response = parse<RegistrationResponseJSON>(responseJson)
      const result = await verify(() => verifyRegistrationResponse({ response, ...expected(optionsJson) }))
      if (!result.verified) throw new PasskeyVerificationError('The registration was not verified.')

      const info = result.registrationInfo

      return {
        credentialId: new Uint8Array(Buffer.from(info.credential.id, 'base64url')),
        publicKey: new Uint8Array(info.credential.publicKey),
        signCount: info.credential.counter,
        transports: info.credential.transports ?? response.response.transports ?? [],
        aaguid: info.aaguid === NO_AAGUID ? undefined : info.aaguid,
        backupEligible: info.credentialDeviceType === 'multiDevice',
        backedUp: info.credentialBackedUp,
      }
    },

    async createSignInOptions() {
      const created = await generateAuthenticationOptions({ rpID: options.rpId, allowCredentials: [], userVerification: 'required', timeout })
      return JSON.stringify(created)
    },

    async verifySignIn(optionsJson, responseJson, credential) {
      const response = parse<AuthenticationResponseJSON>(responseJson)
      const result = await verify(() =>
        verifyAuthenticationResponse({
          response,
          ...expected(optionsJson),
          credential: {
            id: b64u(credential.credentialId),
            publicKey: new Uint8Array(credential.publicKey),
            counter: credential.signCount,
            transports: credential.transports,
          },
        }),
      )

      if (!result.verified) throw new PasskeyVerificationError('The sign-in was not verified.')

      return {
        credentialId: new Uint8Array(Buffer.from(result.authenticationInfo.credentialID, 'base64url')),
        userHandle: new Uint8Array(Buffer.from(response.response.userHandle ?? '', 'base64url')),
        signCount: result.authenticationInfo.newCounter,
        backedUp: result.authenticationInfo.credentialBackedUp,
      }
    },
  }
}
