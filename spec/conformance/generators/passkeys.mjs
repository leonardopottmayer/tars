// Writes spec/conformance/passkeys.json: WebAuthn ceremonies recorded with a software authenticator.
// Run from the repository root: node spec/conformance/generators/passkeys.mjs
// Every case is signed for real, so a refused case is refused for the one rule it breaks.
import { createECDH, createHash, createPrivateKey, sign } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const RP_ID = 'example.com'
const ORIGIN = 'https://example.com'
const b64u = (buf) => Buffer.from(buf).toString('base64url')
const sha256 = (data) => createHash('sha256').update(data).digest()

// --- minimal CBOR (RFC 8949): ints, byte and text strings, maps ---
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n])
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n])
  if (n < 0x10000) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff])
  throw new Error('too long')
}
function cbor(v) {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') { const b = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, b.length), b]) }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v])
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])])
  throw new Error('unsupported')
}

// A fixed P-256 key, so the credential's public key stays the same when the file is regenerated.
const d = Buffer.from('3f8c2a91d4e6b70c5a1f9e3d2b8c7a6f5e4d3c2b1a09f8e7d6c5b4a392817061', 'hex')
const ecdh = createECDH('prime256v1')
ecdh.setPrivateKey(d)
const pub = ecdh.getPublicKey() // 0x04 ‖ x ‖ y
const x = pub.subarray(1, 33)
const y = pub.subarray(33, 65)
const privateKey = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(x), y: b64u(y) }, format: 'jwk' })
const coseKey = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, x], [-3, y]]))

const credentialId = sha256('tars passkey conformance credential').subarray(0, 16)
const userHandle = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
const aaguid = Buffer.from('fbfc3007154e4ecc8c0b6e020557d7bd', 'hex') // iCloud Keychain
const challenge = (label) => b64u(sha256(`challenge ${label}`))

const UP = 0x01, UV = 0x04, BE = 0x08, BS = 0x10, AT = 0x40
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }

function clientData(type, chal, origin = ORIGIN) {
  return Buffer.from(JSON.stringify({ type, challenge: chal, origin, crossOrigin: false }))
}

function creationOptions(chal) {
  return {
    rp: { id: RP_ID, name: 'Example' },
    user: { id: b64u(userHandle), name: 'ana@example.com', displayName: 'Ana' },
    challenge: chal,
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    timeout: 60000,
    excludeCredentials: [],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none',
  }
}

function requestOptions(chal) {
  return { challenge: chal, timeout: 60000, rpId: RP_ID, allowCredentials: [], userVerification: 'required' }
}

function registration(label, { rpId = RP_ID, origin = ORIGIN, flags = UP | UV | BE | BS | AT, type = 'webauthn.create', signedChallenge } = {}) {
  const chal = challenge(label)
  const authData = Buffer.concat([
    sha256(rpId), Buffer.from([flags]), u32(0),
    aaguid, Buffer.from([0, credentialId.length]), credentialId, coseKey,
  ])
  const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))
  return {
    options: creationOptions(chal),
    response: {
      id: b64u(credentialId), rawId: b64u(credentialId), type: 'public-key',
      response: {
        clientDataJSON: b64u(clientData(type, signedChallenge ?? chal, origin)),
        attestationObject: b64u(attestationObject),
        transports: ['hybrid', 'internal'],
      },
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
    },
  }
}

function signIn(label, { counter = 0, rpId = RP_ID, origin = ORIGIN, flags = UP | UV | BE | BS, handle = userHandle, breakSignature = false } = {}) {
  const chal = challenge(label)
  const authData = Buffer.concat([sha256(rpId), Buffer.from([flags]), u32(counter)])
  const cd = clientData('webauthn.get', chal, origin)
  const signature = sign('sha256', Buffer.concat([authData, sha256(cd)]), privateKey)
  if (breakSignature) signature[signature.length - 1] ^= 0xff
  return {
    options: requestOptions(chal),
    response: {
      id: b64u(credentialId), rawId: b64u(credentialId), type: 'public-key',
      response: {
        clientDataJSON: b64u(cd),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
        userHandle: b64u(handle),
      },
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
    },
  }
}

const stored = (signCount) => ({ id: b64u(credentialId), userHandle: b64u(userHandle), publicKey: b64u(coseKey), signCount })
const VERIFY = 'Tars.Passkey.VerificationFailed'

const vectors = {
  description:
    "Passkey ceremonies (spec/passkeys.md), recorded with a software authenticator and generated by generators/passkeys.mjs. " +
    "'rpId' and 'origins' are the relying party's options. 'registration' cases: the creation options the ceremony was opened with, " +
    "the browser's response, and either 'expected' (the stored credential) or 'error'. 'signIn' cases: the request options, the response, " +
    "the stored credential ('credential', absent when none is stored), and either 'expected' (user handle and new counter) or 'error'. " +
    "Binaries are base64url without padding; 'publicKey' is the COSE key.",
  rpId: RP_ID,
  origins: [ORIGIN],
  registration: [
    {
      name: 'a synced passkey', ...registration('reg ok'),
      expected: { credentialId: b64u(credentialId), userHandle: b64u(userHandle), publicKey: b64u(coseKey), signCount: 0, aaguid: 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd', backupEligible: true, backedUp: true, transports: ['hybrid', 'internal'] },
    },
    {
      name: 'a device-bound passkey', ...registration('reg device', { flags: UP | UV | AT }),
      expected: { credentialId: b64u(credentialId), userHandle: b64u(userHandle), publicKey: b64u(coseKey), signCount: 0, aaguid: 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd', backupEligible: false, backedUp: false, transports: ['hybrid', 'internal'] },
    },
    { name: 'another origin', ...registration('reg origin', { origin: 'https://evil.example' }), error: VERIFY },
    { name: 'another RP ID', ...registration('reg rp', { rpId: 'evil.example' }), error: VERIFY },
    { name: 'no user verification', ...registration('reg uv', { flags: UP | BE | BS | AT }), error: VERIFY },
    { name: 'a challenge the ceremony did not issue', ...registration('reg challenge', { signedChallenge: challenge('something else') }), error: VERIFY },
    { name: 'a sign-in response type', ...registration('reg type', { type: 'webauthn.get' }), error: VERIFY },
  ],
  signIn: [
    { name: 'a synced passkey, counter always zero', ...signIn('in ok'), credential: stored(0), expected: { userHandle: b64u(userHandle), credentialId: b64u(credentialId), signCount: 0 } },
    { name: 'a counter that goes up', ...signIn('in counter up', { counter: 6, flags: UP | UV }), credential: stored(5), expected: { userHandle: b64u(userHandle), credentialId: b64u(credentialId), signCount: 6 } },
    { name: 'a counter that goes back (cloned key)', ...signIn('in counter back', { counter: 5, flags: UP | UV }), credential: stored(10), error: VERIFY },
    { name: 'a counter that stays (cloned key)', ...signIn('in counter same', { counter: 3, flags: UP | UV }), credential: stored(3), error: VERIFY },
    { name: 'another origin', ...signIn('in origin', { origin: 'https://evil.example' }), credential: stored(0), error: VERIFY },
    { name: 'another RP ID', ...signIn('in rp', { rpId: 'evil.example' }), credential: stored(0), error: VERIFY },
    { name: 'no user verification', ...signIn('in uv', { flags: UP | BE | BS }), credential: stored(0), error: VERIFY },
    { name: 'a broken signature', ...signIn('in sig', { breakSignature: true }), credential: stored(0), error: VERIFY },
    { name: 'a user handle that does not own the credential', ...signIn('in handle', { handle: Buffer.from('ffeeddccbbaa99887766554433221100', 'hex') }), credential: stored(0), error: VERIFY },
    { name: 'a credential that is not stored', ...signIn('in unknown'), error: 'Tars.Passkey.UnknownCredential' },
  ],
}

writeFileSync(new URL('../passkeys.json', import.meta.url), JSON.stringify(vectors, null, 2) + '\n')
console.log('wrote spec/conformance/passkeys.json')
