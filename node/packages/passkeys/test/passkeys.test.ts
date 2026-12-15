import { TarsError } from '@leonardopottmayer/tars-core'
import { describe, expect, it } from 'vitest'
import {
  counterMovedOn,
  memoryPasskeyCeremonyStore,
  passkeyService,
  type PasskeyCredentialStore,
  type PasskeyEngine,
  PasskeyVerificationError,
  type StoredPasskey,
} from '../src/index.js'

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url')
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'))
const options = { rpId: 'example.com', rpName: 'Example', origins: ['https://example.com'] }
function listStore(): PasskeyCredentialStore & { passkeys: StoredPasskey[] } {
  const passkeys: StoredPasskey[] = []
  const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b))
  return {
    passkeys,
    find: async (id) => passkeys.find((p) => same(p.credentialId, id)),
    list: async (handle) => passkeys.filter((p) => same(p.userHandle, handle)),
    add: async (p) => void passkeys.push(p),
    async recordUse(id, signCount, backedUp, usedAt) {
      const p = passkeys.find((x) => same(x.credentialId, id))!
      Object.assign(p, { signCount, backedUp, lastUsedAt: usedAt })
    },
  }
}

function setup(engine: PasskeyEngine) {
  let now = Date.parse('2026-12-15T12:00:00Z')
  const credentials = listStore()
  const ceremonies = memoryPasskeyCeremonyStore(() => now)
  const service = passkeyService({ engine, credentials, ceremonies, options, now: () => now })
  return { service, credentials, ceremonies, tick: (ms: number) => (now += ms), at: () => new Date(now) }
}

const code = async (p: Promise<unknown>) => {
  const e = await p.then(() => undefined, (e: unknown) => e)
  expect(e).toBeInstanceOf(TarsError)
  return (e as TarsError).code
}

describe('passkeyService', () => {
  const user = { handle: bytes('AAECAw'), name: 'ana', displayName: 'Ana' }
  const fake = (over: Partial<PasskeyEngine> = {}): PasskeyEngine => ({
    createRegistrationOptions: async (_u, exclude) => JSON.stringify({ exclude: exclude.map(b64u) }),
    verifyRegistration: async () => ({ credentialId: bytes('Y3JlZA'), publicKey: bytes('cGs'), signCount: 0, transports: ['internal'], backupEligible: true, backedUp: true }),
    createSignInOptions: async () => '{}',
    verifySignIn: async (_o, _r, cred) => ({ credentialId: cred.credentialId, userHandle: cred.userHandle, signCount: 0, backedUp: true }),
    ...over,
  })
  const signInResponse = JSON.stringify({ rawId: 'Y3JlZA' })

  it('registers, excludes the user\'s passkeys next time, and refuses the same credential twice', async () => {
    const { service, credentials } = setup(fake())
    const first = await service.beginRegistration(user)
    expect(JSON.parse(first.optionsJson).exclude).toEqual([])
    await service.finishRegistration(first.ceremonyId, '{}', 'Phone')
    expect(credentials.passkeys).toHaveLength(1)

    const second = await service.beginRegistration(user)
    expect(JSON.parse(second.optionsJson).exclude).toEqual(['Y3JlZA'])
    expect(await code(service.finishRegistration(second.ceremonyId, '{}', 'Phone'))).toBe('Tars.Passkey.CredentialExists')
  })

  it('uses a ceremony once, refuses it expired or of the other kind', async () => {
    const { service, tick } = setup(fake())
    const c = await service.beginRegistration(user)
    await service.finishRegistration(c.ceremonyId, '{}', 'Phone')
    expect(await code(service.finishRegistration(c.ceremonyId, '{}', 'Phone'))).toBe('Tars.Passkey.CeremonyNotFound')

    const late = await service.beginSignIn()
    tick(301_000)
    expect(await code(service.finishSignIn(late.ceremonyId, signInResponse))).toBe('Tars.Passkey.CeremonyNotFound')

    const other = await service.beginSignIn()
    expect(await code(service.finishRegistration(other.ceremonyId, '{}', 'Phone'))).toBe('Tars.Passkey.CeremonyNotFound')
  })

  it('turns an engine refusal into VerificationFailed', async () => {
    const { service } = setup(fake({ verifyRegistration: async () => { throw new PasskeyVerificationError('bad origin') } }))
    const c = await service.beginRegistration(user)
    expect(await code(service.finishRegistration(c.ceremonyId, '{}', 'Phone'))).toBe('Tars.Passkey.VerificationFailed')
  })

  it('signs in, records the use, and refuses an unknown or unreadable credential', async () => {
    const { service, credentials, at } = setup(fake())
    const r = await service.beginRegistration(user)
    await service.finishRegistration(r.ceremonyId, '{}', 'Phone')

    const s = await service.beginSignIn()
    const signIn = await service.finishSignIn(s.ceremonyId, signInResponse)
    expect(b64u(signIn.userHandle)).toBe('AAECAw')
    expect(credentials.passkeys[0]!.lastUsedAt).toEqual(at())

    const unknown = await service.beginSignIn()
    expect(await code(service.finishSignIn(unknown.ceremonyId, JSON.stringify({ rawId: 'b3RoZXI' })))).toBe('Tars.Passkey.UnknownCredential')
    const unreadable = await service.beginSignIn()
    expect(await code(service.finishSignIn(unreadable.ceremonyId, 'not json'))).toBe('Tars.Passkey.VerificationFailed')
  })

  it('checks the owner and the counter itself, whatever the engine says', async () => {
    const { service } = setup(fake({ verifySignIn: async (_o, _r, cred) => ({ credentialId: cred.credentialId, userHandle: bytes('OTHER'), signCount: 0, backedUp: true }) }))
    const r = await service.beginRegistration(user)
    await service.finishRegistration(r.ceremonyId, '{}', 'Phone')
    const s = await service.beginSignIn()
    expect(await code(service.finishSignIn(s.ceremonyId, signInResponse))).toBe('Tars.Passkey.VerificationFailed')
  })

  it.each([[0, 0, true], [0, 1, true], [5, 6, true], [5, 5, false], [5, 4, false], [5, 0, false]])(
    'counter %i then %i moves on: %s', (stored, received, ok) => expect(counterMovedOn(stored, received)).toBe(ok))

  it('refuses bad options at once', () => {
    const make = (o: Partial<typeof options>) => () => passkeyService({ engine: fake(), credentials: listStore(), ceremonies: memoryPasskeyCeremonyStore(), options: { ...options, ...o } })
    expect(make({ rpId: ' ' })).toThrow(/rpId/)
    expect(make({ rpName: '' })).toThrow(/rpName/)
    expect(make({ origins: [] })).toThrow(/origin/)
    expect(make({ origins: ['example.com'] })).toThrow(/absolute/)
  })
})
