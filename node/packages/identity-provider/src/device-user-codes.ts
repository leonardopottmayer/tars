import { randomInt } from 'node:crypto'

/** Device flow user codes (RFC 8628, section 6.1): 8 characters with no vowels, shown as `XXXX-XXXX`. */
export const deviceUserCodes = {
  alphabet: 'BCDFGHJKLMNPQRSTVWXZ',
  length: 8,
  generate: () => Array.from({ length: 8 }, () => deviceUserCodes.alphabet[randomInt(deviceUserCodes.alphabet.length)]).join(''),
  display: (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code),
  /** What the user typed, uppercased with everything outside the alphabet removed. */
  normalize: (input: string) => [...input.toUpperCase()].filter((c) => deviceUserCodes.alphabet.includes(c)).join(''),
}
