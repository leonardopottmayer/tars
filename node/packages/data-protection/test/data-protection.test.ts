import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { SecretProtectionError, secretProtector } from '../src/index.js'

interface Vectors {
  keys: Record<string, string>
  unprotect: { protected: string; context: string; plaintext?: string; fails?: boolean }[]
}
const spec = vectors<Vectors>('protected-data')
const protector = secretProtector({ keys: spec.keys, activeKeyVersion: 'v1' })

describe('spec conformance', () => {
  it.each(spec.unprotect)('unprotects $protected', (c) => {
    if (c.fails) expect(() => protector.unprotect(c.protected, c.context)).toThrow(SecretProtectionError)
    else expect(protector.unprotect(c.protected, c.context)).toBe(c.plaintext)
  })
})

describe('secretProtector', () => {
  it('round-trips under the active key, with a fresh nonce each time', () => {
    const rotated = secretProtector({ keys: spec.keys, activeKeyVersion: 'v2' })
    const a = rotated.protect('çãö 🔐', 'cards.42')
    expect(a).toMatch(/^v2\.[A-Za-z0-9+/]+={0,2}$/)
    expect(rotated.protect('çãö 🔐', 'cards.42')).not.toBe(a)
    expect(protector.unprotect(a, 'cards.42')).toBe('çãö 🔐')
    expect(() => protector.unprotect(a, 'cards.43')).toThrow(SecretProtectionError)
  })

  it('refuses bad configuration at once', () => {
    expect(() => secretProtector({ keys: { v1: 'c2hvcnQ=' }, activeKeyVersion: 'v1' })).toThrow(/32 bytes/)
    expect(() => secretProtector({ keys: spec.keys, activeKeyVersion: 'v3' })).toThrow(/not among/)
  })
})
