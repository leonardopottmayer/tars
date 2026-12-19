// Writes spec/conformance/identity-provider.json: the checkable rules of spec/identity-provider.md.
// Run from the repository root: node spec/conformance/generators/identity-provider.mjs
// DPoP proofs are signed for real, so a refused case is refused for the one rule it breaks.
import { createECDH, createHash, createPrivateKey, sign } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const NOW = 1767225600 // 2026-01-01T00:00:00Z: proofs are checked at this instant
const b64u = (data) => Buffer.from(data).toString('base64url')
const sha256 = (data) => createHash('sha256').update(data).digest()

// --- PKCE (RFC 7636). The first case is RFC 7636's appendix B.
const pkce = [
  { reason: "RFC 7636's example", verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk' },
  { reason: '128 characters, the longest', verifier: 'a'.repeat(64) + '-._~' + 'Z'.repeat(60) },
  { reason: '43 characters, the shortest', verifier: '0123456789abcdefghijklmnopqrstuvwxyzABCDEFG' },
  { reason: '42 characters', verifier: '0123456789abcdefghijklmnopqrstuvwxyzABCDEF', fails: true },
  { reason: '129 characters', verifier: 'a'.repeat(129), fails: true },
  { reason: 'a character outside the unreserved set', verifier: '0123456789abcdefghijklmnopqrstuvwxyzABCDEF+', fails: true },
].map((c) => (c.fails ? c : { ...c, challenge: b64u(sha256(Buffer.from(c.verifier, 'ascii'))) }))

// --- Redirect URIs: exact match, the port ignored only for loopback IP literals.
const redirectUris = [
  { reason: 'the same string', registered: 'https://app.example/callback', requested: 'https://app.example/callback', matches: true },
  { reason: 'a trailing slash differs', registered: 'https://app.example/callback', requested: 'https://app.example/callback/', matches: false },
  { reason: 'case differs in the path', registered: 'https://app.example/callback', requested: 'https://app.example/Callback', matches: false },
  { reason: 'an extra query', registered: 'https://app.example/callback', requested: 'https://app.example/callback?x=1', matches: false },
  { reason: 'another port on https', registered: 'https://app.example/callback', requested: 'https://app.example:8443/callback', matches: false },
  { reason: 'loopback IPv4, any port', registered: 'http://127.0.0.1/callback', requested: 'http://127.0.0.1:51004/callback', matches: true },
  { reason: 'loopback IPv4, registered with a port', registered: 'http://127.0.0.1:8080/callback', requested: 'http://127.0.0.1:51004/callback', matches: true },
  { reason: 'loopback IPv6, any port', registered: 'http://[::1]/callback', requested: 'http://[::1]:51004/callback', matches: true },
  { reason: 'loopback, another path', registered: 'http://127.0.0.1/callback', requested: 'http://127.0.0.1:51004/other', matches: false },
  { reason: 'localhost is not a loopback literal', registered: 'http://localhost/callback', requested: 'http://localhost:51004/callback', matches: false },
  { reason: 'a private-use scheme', registered: 'com.example.app:/callback', requested: 'com.example.app:/callback', matches: true },
]

// --- Redirect URIs a client may register.
const registrableRedirectUris = [
  { uri: 'https://app.example/callback', valid: true },
  { uri: 'http://127.0.0.1/callback', valid: true },
  { uri: 'http://[::1]:8080/callback', valid: true },
  { uri: 'com.example.app:/callback', valid: true },
  { uri: 'http://app.example/callback', valid: false, reason: 'http on a host that is not a loopback literal' },
  { uri: 'http://localhost/callback', valid: false, reason: 'localhost is not a loopback literal' },
  { uri: 'https://app.example/callback#frag', valid: false, reason: 'a fragment' },
  { uri: 'https://*.example/callback', valid: false, reason: 'a wildcard' },
  { uri: 'myapp:/callback', valid: false, reason: 'a private-use scheme without a dot' },
  { uri: '/callback', valid: false, reason: 'not absolute' },
]

// --- Client ID Metadata Document URLs.
const clientIdMetadataUrls = [
  { url: 'https://app.example/oauth/client.json', valid: true },
  { url: 'https://claude.ai/oauth/mcp-oauth-client-metadata', valid: true },
  { url: 'http://app.example/client.json', valid: false, reason: 'not https' },
  { url: 'https://app.example', valid: false, reason: 'no path' },
  { url: 'https://app.example/', valid: false, reason: 'the path is /' },
  { url: 'https://app.example/client.json#x', valid: false, reason: 'a fragment' },
  { url: 'https://user:pw@app.example/client.json', valid: false, reason: 'user info' },
  { url: 'https://app.example/a/../client.json', valid: false, reason: 'a .. segment' },
  { url: 'https://app.example/./client.json', valid: false, reason: 'a . segment' },
  { url: 'https://app.example:8443/client.json', valid: false, reason: 'a port other than the default' },
  { url: 'https://app.example/' + 'a'.repeat(2030), valid: false, reason: 'longer than 2048 characters' },
]

// --- Device user codes.
const deviceUserCodes = {
  alphabet: 'BCDFGHJKLMNPQRSTVWXZ',
  length: 8,
  display: [{ code: 'BCDFGHJK', shown: 'BCDF-GHJK' }, { code: 'WXZQRSTV', shown: 'WXZQ-RSTV' }],
  normalize: [
    { input: 'BCDF-GHJK', normalized: 'BCDFGHJK' },
    { input: 'bcdf-ghjk', normalized: 'BCDFGHJK' },
    { input: ' bcdf ghjk ', normalized: 'BCDFGHJK' },
    { input: 'BCDFGHJK', normalized: 'BCDFGHJK' },
    { input: 'BC.DF_GH/JK', normalized: 'BCDFGHJK' },
  ],
}

// --- DPoP (RFC 9449): a fixed P-256 client key, proofs checked at NOW.
function ecKey(hex) {
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(Buffer.from(hex, 'hex'))
  const pub = ecdh.getPublicKey()
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }
  return { jwk, d: b64u(ecdh.getPrivateKey()), privateKey: createPrivateKey({ key: { ...jwk, d: b64u(ecdh.getPrivateKey()) }, format: 'jwk' }) }
}
const thumbprint = (jwk) => b64u(sha256(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })))
const client = ecKey('4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c')
const other = ecKey('5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d')

const ACCESS_TOKEN = 'eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJl'
const ath = b64u(sha256(Buffer.from(ACCESS_TOKEN, 'ascii')))

function proof(claims, { typ = 'dpop+jwt', alg = 'ES256', key = client, jwk = key.jwk } = {}) {
  const header = { typ, alg, jwk }
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`
  if (alg === 'none') return `${input}.`
  return `${input}.${b64u(sign('sha256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }))}`
}
const tokenClaims = (over = {}) => ({ jti: 'proof-1', htm: 'POST', htu: 'https://id.example/connect/token', iat: NOW, ...over })
const resourceClaims = (over = {}) => ({ jti: 'proof-2', htm: 'GET', htu: 'https://api.example/mcp', iat: NOW, ath, ...over })

const dpopToken = [
  { reason: 'a valid proof', proof: proof(tokenClaims()), jkt: thumbprint(client.jwk) },
  { reason: 'iat 50 s ago', proof: proof(tokenClaims({ iat: NOW - 50 })), jkt: thumbprint(client.jwk) },
  { reason: 'iat 50 s ahead', proof: proof(tokenClaims({ iat: NOW + 50 })), jkt: thumbprint(client.jwk) },
  { reason: 'iat 90 s ago', proof: proof(tokenClaims({ iat: NOW - 90 })), fails: true },
  { reason: 'iat 90 s ahead', proof: proof(tokenClaims({ iat: NOW + 90 })), fails: true },
  { reason: 'another method', proof: proof(tokenClaims({ htm: 'GET' })), fails: true },
  { reason: 'another URL', proof: proof(tokenClaims({ htu: 'https://id.example/connect/par' })), fails: true },
  { reason: 'typ JWT', proof: proof(tokenClaims(), { typ: 'JWT' }), fails: true },
  { reason: 'alg none', proof: proof(tokenClaims(), { alg: 'none' }), fails: true },
  { reason: 'the jwk holds a private key', proof: proof(tokenClaims(), { jwk: { ...client.jwk, d: client.d } }), fails: true },
  { reason: 'signed by a key other than its jwk', proof: proof(tokenClaims(), { key: other, jwk: client.jwk }), fails: true },
  { reason: 'no jti', proof: proof({ htm: 'POST', htu: 'https://id.example/connect/token', iat: NOW }), fails: true },
]

const dpopResource = [
  { reason: 'a valid proof for the token', url: 'https://api.example/mcp', proof: proof(resourceClaims()), jkt: thumbprint(client.jwk) },
  { reason: 'the request has a query; htu has none', url: 'https://api.example/mcp?page=2', proof: proof(resourceClaims()), jkt: thumbprint(client.jwk) },
  { reason: 'no ath', url: 'https://api.example/mcp', proof: proof(resourceClaims({ ath: undefined })), jkt: thumbprint(client.jwk), fails: true },
  { reason: 'ath of another token', url: 'https://api.example/mcp', proof: proof(resourceClaims({ ath: b64u(sha256('another')) })), jkt: thumbprint(client.jwk), fails: true },
  { reason: "the proof's key is not the token's cnf.jkt", url: 'https://api.example/mcp', proof: proof(resourceClaims(), { key: other }), jkt: thumbprint(client.jwk), fails: true },
]

// --- Mutual TLS: the cnf of a certificate, given as DER or as an RFC 9440 Client-Cert header.
const CERT = 'MIIBpDCCAUqgAwIBAgIBATAKBggqhkjOPQQDAjAwMRUwEwYDVQQKDAxUYXJzIEV4YW1wbGUxFzAVBgNVBAMMDm9yZGVycy1zZXJ2aWNlMCAXDTI2MTIxOTEyMzQ1MFoYDzIxMjYxMTI1MTIzNDUwWjAwMRUwEwYDVQQKDAxUYXJzIEV4YW1wbGUxFzAVBgNVBAMMDm9yZGVycy1zZXJ2aWNlMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEKz8CVirksKSt2RZbPRG+XQWAC3W7LhvPPq3vUcp0/mp8Z2vK1UfncKB5B5rBeyldTojcGOkviHus6AjS84OTLKNTMFEwHQYDVR0OBBYEFEDiGwaRTe7zNKUaDzSO2lXuBGhcMB8GA1UdIwQYMBaAFEDiGwaRTe7zNKUaDzSO2lXuBGhcMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSAAwRQIhAMFQkB+MmMHhvZO2R+h9SrYWRA156yMR+31OOnRsgKEbAiA9E9oavSqwYcwfrs/RLK9UzYKNu0JBYwFz74OMyq1Ojg=='
const certificates = [{
  derBase64: CERT,
  clientCertHeader: `:${CERT}:`,
  subjectDn: 'CN=orders-service,O=Tars Example',
  'x5t#S256': b64u(sha256(Buffer.from(CERT, 'base64'))),
}]

// --- Where metadata lives.
const resourceMetadataUrls = [
  { resource: 'https://api.example/mcp', metadata: 'https://api.example/.well-known/oauth-protected-resource/mcp' },
  { resource: 'https://api.example', metadata: 'https://api.example/.well-known/oauth-protected-resource' },
  { resource: 'https://api.example/', metadata: 'https://api.example/.well-known/oauth-protected-resource' },
  { resource: 'https://api.example:8443/tools/mcp', metadata: 'https://api.example:8443/.well-known/oauth-protected-resource/tools/mcp' },
]
const authorizationServerMetadataUrls = [
  { issuer: 'https://id.example', oauth: 'https://id.example/.well-known/oauth-authorization-server', openid: 'https://id.example/.well-known/openid-configuration' },
  { issuer: 'https://id.example/tenant-1', oauth: 'https://id.example/.well-known/oauth-authorization-server/tenant-1', openid: 'https://id.example/tenant-1/.well-known/openid-configuration' },
]

writeFileSync('spec/conformance/identity-provider.json', JSON.stringify({
  description: "The checkable rules of spec/identity-provider.md. 'pkce': a verifier gives 'challenge' (S256), or is refused when 'fails'. 'redirectUris': whether 'requested' matches 'registered'. 'registrableRedirectUris' and 'clientIdMetadataUrls': whether each is accepted ('valid'). 'deviceUserCodes': a code is shown as 'shown'; what the user types normalizes to 'normalized'. 'dpop': at instant 'now', a proof at the token endpoint ('dpopToken', for POST 'tokenUrl') or at a resource ('dpopResource', for GET 'url' with 'accessToken') is accepted and its key's thumbprint is 'jkt', or refused when 'fails'; for 'dpopResource', 'jkt' is the token's cnf.jkt. 'certificates': a client certificate's cnf thumbprint 'x5t#S256', from its DER or its Client-Cert header, and its subject as an RFC 4514 string ('subjectDn'). 'resourceMetadataUrls' and 'authorizationServerMetadataUrls': where the metadata of a resource or an issuer is.",
  pkce,
  redirectUris,
  registrableRedirectUris,
  clientIdMetadataUrls,
  deviceUserCodes,
  now: NOW,
  proofLifetimeSeconds: 60,
  tokenUrl: 'https://id.example/connect/token',
  accessToken: ACCESS_TOKEN,
  dpopToken,
  dpopResource,
  certificates,
  resourceMetadataUrls,
  authorizationServerMetadataUrls,
}, null, 2) + '\n')
