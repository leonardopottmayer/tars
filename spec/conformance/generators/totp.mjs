// Writes spec/conformance/totp.json. Run from the repository root: node spec/conformance/generators/totp.mjs
// Codes come from a plain RFC 6238 implementation over node:crypto, checked against the RFC's own table below.
import { createHash, createHmac } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const base32 = (bytes) => {
  let bits = 0, value = 0, out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5 }
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out
}
const code = (key, step) => {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const h = createHmac('sha1', key).update(counter).digest()
  const o = h[19] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
const stepOf = (unix) => Math.floor(unix / 30)

// RFC 6238, Appendix B, SHA-1: the 8-digit codes; a 6-digit code is their last six digits.
const key = Buffer.from('12345678901234567890')
const rfc = { 59: '94287082', 1111111109: '07081804', 1111111111: '14050471', 1234567890: '89005924', 2000000000: '69279037', 20000000000: '65353130' }
for (const [t, c] of Object.entries(rfc))
  if (code(key, stepOf(Number(t))) !== c.slice(2)) throw new Error(`RFC vector ${t} does not match`)

const secret = base32(key)
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
const uri = (issuer, account) =>
  `otpauth://totp/${enc(issuer)}:${enc(account)}?secret=${secret}&issuer=${enc(issuer)}&algorithm=SHA1&digits=6&period=30`

const NOW = 1111111111
const step = stepOf(NOW)
const at = (offset) => code(key, step + offset)
const normalize = (c) => c.replace(/[-\s]/g, '').toUpperCase()
const sha256 = (s) => createHash('sha256').update(s).digest('hex')

writeFileSync('spec/conformance/totp.json', JSON.stringify({
  description: "TOTP as spec/totp.md says. 'secret' is RFC 6238's SHA-1 key in Base32. 'codes': the code of the step of each unix time. 'uris': the enrollment URI for an issuer and account. 'verify': at unix time 'now', with 'lastUsedStep' already recorded (null: none), 'code' gives the matched 'step', or fails when 'fails' is true. 'recoveryCodes': each input normalizes to 'normalized' and is stored as 'hash'.",
  secret,
  codes: Object.keys(rfc).map((t) => ({ unix: Number(t), step: stepOf(Number(t)), code: rfc[t].slice(2) })),
  uris: [
    { issuer: 'Tars', account: 'ana@example.com', uri: uri('Tars', 'ana@example.com') },
    { issuer: 'Tars Example', account: "O'Brien (ops)", uri: uri('Tars Example', "O'Brien (ops)") },
  ],
  now: NOW,
  verify: [
    { reason: 'the current step', code: at(0), lastUsedStep: null, step },
    { reason: 'one step behind (drift)', code: at(-1), lastUsedStep: null, step: step - 1 },
    { reason: 'one step ahead (drift)', code: at(1), lastUsedStep: null, step: step + 1 },
    { reason: 'spaces are ignored', code: `${at(0).slice(0, 3)} ${at(0).slice(3)}`, lastUsedStep: null, step },
    { reason: 'a step after the last used one', code: at(0), lastUsedStep: step - 1, step },
    { reason: 'two steps behind', code: at(-2), lastUsedStep: null, fails: true },
    { reason: 'two steps ahead', code: at(2), lastUsedStep: null, fails: true },
    { reason: 'replayed: the step was already used', code: at(0), lastUsedStep: step, fails: true },
    { reason: 'an older step than the last used one', code: at(-1), lastUsedStep: step, fails: true },
    { reason: 'wrong code', code: at(0) === '000000' ? '111111' : '000000', lastUsedStep: null, fails: true },
    { reason: 'five digits', code: at(0).slice(1), lastUsedStep: null, fails: true },
    { reason: 'not digits', code: 'abcdef', lastUsedStep: null, fails: true },
  ],
  recoveryCodes: ['ABCDE-FGHIJ', 'abcde-fghij', ' ABCDE FGHIJ ', 'KLMNO-PQ234'].map((input) => ({ input, normalized: normalize(input), hash: sha256(normalize(input)) })),
}, null, 2) + '\n')
