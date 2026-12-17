// Writes spec/conformance/tokens.json: access tokens a verifier must accept or refuse (spec/tokens.md).
// Run from the repository root: node spec/conformance/generators/tokens.mjs
// Every token is signed for real, so a refused case is refused for the one rule it breaks.
import { createECDH, createHmac, createPrivateKey, sign } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const ISSUER = 'https://issuer.example'
const AUDIENCE = 'orders-api'
const NOW = 1767225600 // 2026-01-01T00:00:00Z: verifiers run the cases at this instant
const b64u = (data) => Buffer.from(data).toString('base64url')

// Fixed P-256 keys, so the JWKS stays the same when the file is regenerated.
function key(kid, hex) {
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(Buffer.from(hex, 'hex'))
  const pub = ecdh.getPublicKey()
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)), kid, use: 'sig', alg: 'ES256' }
  return { jwk, privateKey: createPrivateKey({ key: { ...jwk, d: b64u(ecdh.getPrivateKey()) }, format: 'jwk' }) }
}
const k1 = key('key-1', '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809')
const k2 = key('key-2', '2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a')
const stranger = key('key-9', '3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b')

const claims = (over = {}) => ({
  iss: ISSUER, aud: AUDIENCE, sub: 'user-1', client_id: 'orders-web', jti: '0123456789abcdef0123456789abcdef',
  iat: NOW - 60, exp: NOW + 600, ...over,
})
function jwt(payload, { alg = 'ES256', typ = 'at+jwt', kid = 'key-1', with: signer = k1 } = {}) {
  const header = { alg, ...(typ === null ? {} : { typ }), kid }
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`
  if (alg === 'none') return `${input}.`
  const signature = alg === 'HS256'
    ? createHmac('sha256', 'a-shared-secret-of-at-least-32-bytes!').update(input).digest()
    : sign('sha256', Buffer.from(input), { key: signer.privateKey, dsaEncoding: 'ieee-p1363' })
  return `${input}.${b64u(signature)}`
}
const tampered = (token) => {
  const [h, p, s] = token.split('.')
  return `${h}.${b64u(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: 'admin' }))}.${s}`
}

const cases = [
  { reason: 'a valid token', token: jwt(claims()), sub: 'user-1' },
  { reason: 'signed with the second published key', token: jwt(claims(), { kid: 'key-2', with: k2 }), sub: 'user-1' },
  { reason: 'an audience array that holds this service', token: jwt(claims({ aud: ['billing-api', AUDIENCE] })), sub: 'user-1' },
  { reason: 'expired 30 s ago, inside the 60 s skew', token: jwt(claims({ exp: NOW - 30 })), sub: 'user-1' },
  { reason: 'not before 30 s from now, inside the 60 s skew', token: jwt(claims({ nbf: NOW + 30 })), sub: 'user-1' },
  { reason: 'expired 90 s ago', token: jwt(claims({ exp: NOW - 90 })), fails: true },
  { reason: 'not before 90 s from now', token: jwt(claims({ nbf: NOW + 90 })), fails: true },
  { reason: 'typ JWT instead of at+jwt', token: jwt(claims(), { typ: 'JWT' }), fails: true },
  { reason: 'no typ', token: jwt(claims(), { typ: null }), fails: true },
  { reason: 'another issuer', token: jwt(claims({ iss: 'https://other.example' })), fails: true },
  { reason: 'another audience', token: jwt(claims({ aud: 'billing-api' })), fails: true },
  { reason: 'signed by a key the JWKS does not publish', token: jwt(claims(), { kid: 'key-9', with: stranger }), fails: true },
  { reason: 'a claim changed after signing', token: tampered(jwt(claims())), fails: true },
  { reason: 'alg none', token: jwt(claims(), { alg: 'none' }), fails: true },
  { reason: 'HS256, not an accepted algorithm', token: jwt(claims(), { alg: 'HS256' }), fails: true },
]

writeFileSync('spec/conformance/tokens.json', JSON.stringify({
  description: "Access tokens checked as spec/tokens.md says, at the instant 'now' (seconds since the epoch), by a service whose issuer is 'issuer', whose audience is 'audience', that accepts 'algorithms' with 'clockSkewSeconds' of skew and reads its keys from 'jwks'. A case with 'sub' must be accepted with that subject; one with 'fails' must be refused. 'reason' names the rule.",
  issuer: ISSUER,
  audience: AUDIENCE,
  now: NOW,
  clockSkewSeconds: 60,
  algorithms: ['ES256'],
  jwks: { keys: [k1.jwk, k2.jwk] },
  cases,
}, null, 2) + '\n')
