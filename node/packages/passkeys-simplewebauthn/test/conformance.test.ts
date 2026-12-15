import { simpleWebAuthnPasskeyEngine } from '../src/index.js'
import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import {
  memoryPasskeyCeremonyStore,
  passkeyService,
  type PasskeyCredentialStore,
  type PasskeyEngine,
  type StoredPasskey,
} from '@leonardopottmayer/tars-passkeys'

type Json = Record<string, any>
interface Vectors {
  rpId: string
  origins: string[]
  registration: (Json & { name: string; error?: string })[]
  signIn: (Json & { name: string; error?: string })[]
}
const spec = vectors<Vectors>('passkeys')
const bytes = (b64u: string) => new Uint8Array(Buffer.from(b64u, 'base64url'))
const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url')
const options = { rpId: spec.rpId, rpName: 'Example', origins: spec.origins }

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

function setup(engine: PasskeyEngine = simpleWebAuthnPasskeyEngine(options)) {
  let now = Date.parse('2026-12-15T12:00:00Z')
  const credentials = listStore()
  const ceremonies = memoryPasskeyCeremonyStore(() => now)
  const service = passkeyService({ engine, credentials, ceremonies, options, now: () => now })
  return { service, credentials, ceremonies, tick: (ms: number) => (now += ms), at: () => new Date(now) }
}

const code = async (p: Promise<unknown>) => {
  const e = await p.then(() => undefined, (e: unknown) => e)
  expect(e).toHaveProperty('name', 'TarsError')
  return (e as { code?: string }).code
}

describe('spec conformance, through SimpleWebAuthn', () => {
  it.each(spec.registration)('registration: $name', async (c) => {
    const { service, ceremonies, at } = setup()
    await ceremonies.store('c', { kind: 'registration', optionsJson: JSON.stringify(c.options), userHandle: bytes(c.options.user.id) }, new Date(at().getTime() + 60_000))
    const finish = service.finishRegistration('c', JSON.stringify(c.response), 'Phone')
    if (c.error) return expect(await code(finish)).toBe(c.error)

    const p = await finish
    const e = c.expected
    expect([b64u(p.credentialId), b64u(p.userHandle), b64u(p.publicKey)]).toEqual([e.credentialId, e.userHandle, e.publicKey])
    expect({ signCount: p.signCount, aaguid: p.aaguid, backupEligible: p.backupEligible, backedUp: p.backedUp, transports: p.transports })
      .toEqual({ signCount: e.signCount, aaguid: e.aaguid, backupEligible: e.backupEligible, backedUp: e.backedUp, transports: e.transports })
  })

  it.each(spec.signIn)('sign-in: $name', async (c) => {
    const { service, credentials, ceremonies, at } = setup()
    if (c.credential)
      credentials.passkeys.push({
        credentialId: bytes(c.credential.id), userHandle: bytes(c.credential.userHandle), publicKey: bytes(c.credential.publicKey),
        signCount: c.credential.signCount, transports: [], backupEligible: true, backedUp: true, name: 'Phone', createdAt: at(),
      })
    await ceremonies.store('c', { kind: 'sign-in', optionsJson: JSON.stringify(c.options) }, new Date(at().getTime() + 60_000))
    const finish = service.finishSignIn('c', JSON.stringify(c.response))
    if (c.error) return expect(await code(finish)).toBe(c.error)

    const signIn = await finish
    expect([b64u(signIn.userHandle), b64u(signIn.credentialId)]).toEqual([c.expected.userHandle, c.expected.credentialId])
    expect(credentials.passkeys[0]!.signCount).toBe(c.expected.signCount)
  })
})
