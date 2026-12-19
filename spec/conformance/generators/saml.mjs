// Writes spec/conformance/saml.json: HTTP-Redirect AuthnRequests and their signatures (spec/saml.md).
// Run from the repository root: node spec/conformance/generators/saml.mjs
// The keys below are test keys made for these vectors and nothing else.
import { createPrivateKey, sign } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'

const SP_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCGRy654XN2sW+9
VQNAhoNxB9TDvSsUbLMYee0ePUyivg3MpgJysENrATWYlnS1px6C54bNSZ3oUELl
8/dbdo4ntW2Y4z6Cm35YLx/pa1QYyoxGozp7ZyCcWSOY4LanQtLlsBn7o40p3OKe
IgHByjYQHLnjhooowRhpPEe5zZORd/SVQIzMEh0dBVFQNaL1d39VNIW2jeK5gMtX
1TWI7jntQ2W4/jzKh41CVpCZtvWzYiSlpHRR5yk6958hl+MwwNqXF4AT0rZy8sYf
62BbAeTYRjMVt5ZYZBk6OB2b5ZGJiRDB2FKqw28551+JYqDfG3jdUGiM00dGNeky
5CqB1bTRAgMBAAECggEAASN/5DAi/kXtbGXY5/ZsDWyTU5CaWas9To8UIW5EJNon
PE3JFgdkHvds6K0X8sVmxxXnCP0fk22Az7nkplgoRvJtKj99E3b1mJJXuy8/kJFB
JMU0FQFQH7tKx7xaGCuDJdL7OWzO4OTAYDZqHOZV1Iel1OXabJOMnTHXat4xKune
GiOJ2GHSyRTgtHR7BDfJ2F4XJZcb6Hu5MhpZ8aF6dKfAP4QhRtUt4j6WsLW6Xfc/
WVwdF3C+2dEgudzhHziEfMV5IVlMk6t8rQ6pY/LLsS/AIEDax83Fk+ckRrDbsTPq
l7EW2aEaYPY9O8PeJpZWihMfpzm3fsn418YqiUdbAQKBgQC9vz6Yvsq8JQVuYN89
wAEphsVlsw7UeePGS6jbSOPKo0ywLF+khNAbPFbkoeXpAqaX5hTIpRUHQpyNWxIi
BA4cJUNld4C8sQoyixnqluWMVbStV3urNWONmuuqoeiBzjQq8HpQVFZqGJfJHDXI
t0HGUEWr4B5OAlT5T05Qqw0pkQKBgQC1Kcd1pKLagYpKp9phqaIRGW7F4CO8GNvt
+v4m5a0dlEL9STEsYobdCrukddbFqae2Yv1wsDxKekQEiVL55vZcp/jFIQRG7cFD
S2vMUMAJv76i4HIHKahFwUjpcBSbn2m4gqEgwRXXJsjCws6uuAkVvl7QUkBUlYq8
pQyq/pA3QQKBgBmEFznZJlAotlNCiaK3KDDaY78qVgsynPO0hu9+HMvKK+zg+reX
+JhBA/pY3x73cUmp8g+NS4efaIgFwCl83Bzi0e5aJKC7OgDT/dczFYlKmTJaOlIq
qsmHFLvsa+TQwuknT3tv6/L2farYtU7ZfenaL5ROXiTlYWHpTUHBztJRAoGAOY1w
RDttUSVeHaF9ixEs32nI+yvdrl/nXo8iNpE4kfEL5xNdf9A9L/O88N5OwLTJBvQj
t60FOlPlT9ugdKufEIh8S4PVrALUJuDK+jmdCHvVwEC1ePkO8DobQ63LnjTijS9S
qOkuWw+DL/xbVL46hKHZ1SyMK1LmpE962sfMYQECgYAF2Dkbd2Bg2zJsU/DUqbaA
zICGaofxhLfJw2wi2Mnlai8tiu5hSmAEMABailHa6U4WHGYoa0NSAzjf24p9e61N
uYII5wCG2iIBU+y9eBIIwaUTc6IhFHJtlG+MTbYVOI57t55HuFeChu3Um5AKn/S0
TdYtChTUMHQ7KSgxE3CJeg==
-----END PRIVATE KEY-----`
const SP_CERT = `-----BEGIN CERTIFICATE-----
MIIC+jCCAeKgAwIBAgIBAjANBgkqhkiG9w0BAQsFADAVMRMwEQYDVQQDDApzcC5l
eGFtcGxlMCAXDTI2MTIxOTEyMzY1MVoYDzIxMjYxMTI1MTIzNjUxWjAVMRMwEQYD
VQQDDApzcC5leGFtcGxlMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA
hkcuueFzdrFvvVUDQIaDcQfUw70rFGyzGHntHj1Mor4NzKYCcrBDawE1mJZ0tace
gueGzUmd6FBC5fP3W3aOJ7VtmOM+gpt+WC8f6WtUGMqMRqM6e2cgnFkjmOC2p0LS
5bAZ+6ONKdziniIBwco2EBy544aKKMEYaTxHuc2TkXf0lUCMzBIdHQVRUDWi9Xd/
VTSFto3iuYDLV9U1iO457UNluP48yoeNQlaQmbb1s2IkpaR0UecpOvefIZfjMMDa
lxeAE9K2cvLGH+tgWwHk2EYzFbeWWGQZOjgdm+WRiYkQwdhSqsNvOedfiWKg3xt4
3VBojNNHRjXpMuQqgdW00QIDAQABo1MwUTAdBgNVHQ4EFgQUwllkqayWvyg3Li05
Lfd2eL701rYwHwYDVR0jBBgwFoAUwllkqayWvyg3Li05Lfd2eL701rYwDwYDVR0T
AQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAWESQTHC2oEgs4e8GSq2AgYGQ
j3h/bWWi6SduIOq5sN6y1dWHuvo4z4TOM+EIcTA5yqlXQbhaO6EFeLOqAQW3XOrq
BjrKPNS0XbcMJBmFctDYG/F1TsWW/9wNzafHz4WV60Q+2pVekAydK0z8Z/0IZesF
vWcxkqPxfPNrnTtWe+lhToD1h7wM4zxRE4O02H7Ao4CUscr0iaA1+64OrOdKHGO5
eGPGwWX2G9MXFAyoZxQvbUe23aG/zpOgqmx22BhCnQ7vGjBK1ZGl5CU2bdjrrRvY
4w+kaYLPa5dVfxcKrE9VpZ7pC8n5GxcWdNDyoVjLelU8puFSlvwVeVGbDt43xA==
-----END CERTIFICATE-----`
const OTHER_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDJ39zg3Dls8mNz
jK3DaOSoH1x3RQMbN7UT2foJysspwkQmMC5XStTji4jd9ts6SHEdJmHQs5zpPmOj
7xPp711lsm73OsjEJJiGj5M0UnjK4Bl3jYHW8P2mQrMrXee/a6djVMAmKcut4K3j
h2OEbO+L988qJpo/Kui3/X3275HnXfgclr/RJAcyVZUMzQOgLv7S0D3yiySib5Y5
SMECy9MzizvDJzMh57gZ7LMnYOuFwZWxYNSogbDTWKk1e8Qsl0HdR2kYfm9KJOoJ
D8bWRYcDsrfutqEY/RpXBttYodYxGrWSvMTl4w81fWgrCndPiRBf/llbI+/UpMhT
tKFvsJIZAgMBAAECggEABouIUPU5Tc70an3YV5con33+Z9+IIKaUHsPY13hu6p7h
yfTF8kHHpTKUI9FdFwaopC+z/CnWn7lMgbdYOr1uY12yboTGMMj+9cRLgYBeNwJz
aoZ4yMwHbULvjCuY1+i/N8YHqAHmGKN8/8nj8Bpk3QtFX2VHZ8Tixq3xTfapqr0F
lDG86fcuN9TR4cPiuudI/VOk3bO9h7Cy3j9wwW7/ncWnEYXWrxxTpXPp7qgcikYT
1b2Uh1PwkHSnVHtRAD9j8YnDHHvgLstnzA/fYdKfiGD3nt8hY/b1NP392oWioroo
UPCU+KW49m9U+UbiXR9InEpmZ/BMuYbDDQwUZLtWAQKBgQD9PVNUt/bCGzATIo1x
DGg+crJKF9TsaxhVCYzWN4JFWJKBSt85/fYhqrympbW3xAQqQhQVm/FcTFpmaGJa
lzrF83jruOpdzKDOqTWXy0BXwoS0ZNVfB0liW1dJ3Ldjz1SvOuRNP0w6TWkwnK/z
SCaUjbPUQYKv9BWU/lfFGtYp7wKBgQDMEzN6RD/yUWIGIjpnitvfbyxWxsiHatTT
bxIDXQ1IdhiH3tKM+lP0Ss6UrcKHIc9h6h4D2vcXFQPgizz+KoTYt5O2c7+mkPBr
0vn2KgHv21YcO5KTbmIJDKZbo5eDG/3BJpSrvlxruyC41QVzWnacvX6g9oI61oAw
8mIVrfIsdwKBgBsbQFs2IdSfImM59JfgMxxUHJ9vs5vmzsDzd77KTEht9aifQgus
EneCFhVkcXINKkD3t7ykZ45wodCKZdS6kVD1AcGBlpyZtbDJTfJEkEuUh63jiS9V
0VYU3uAKHxsw6yiijiNyng8zkAnjC7Znx7FpBZG3vWxmHRVIsE5p0/jDAoGAEuuE
zkUdmJ2q9N6fg5IAKIrqFXGAje19pcyaYu1xmdI5G/+wjZl3xyJYXLhvXI/p5i4K
clkOp3kvTtYZ5YaTonQCodvBXPP7FkQNIKFsZIx1Q1DSmhCVzjj6A2z7UxB5SjsF
dZbEgshqlDhLtRIiBQ4ce1ffYw0X/XG7Xj8uQKkCgYEAsnvnA1gSjm2E40zrNhK9
d84im4ZcYAWk1mM/olW2yaa6+fONSk1W+w2wOXp76m6YPvM7F/l9PLsCZkryGO9B
eRUplGQdm7r/YTebpQv7H0mpWUosmHIdyycK7NWFxzwailIR4ylFN32l16Qvp2AJ
L991JtuB5peqG/UaMJe83a0=
-----END PRIVATE KEY-----`

const NOW = '2026-01-01T00:00:00Z'
const SSO = 'https://id.example/saml/sso'
const SP = 'https://sp.example/saml'
const RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'
const RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'

const authnRequest = ({ id = '_a1b2c3d4e5f60718293a4b5c6d7e8f90', acs = 'https://sp.example/saml/acs', extra = '', nameIdFormat = 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent' } = {}) =>
  `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${NOW}" Destination="${SSO}"${acs ? ` AssertionConsumerServiceURL="${acs}"` : ''} ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"${extra}><saml:Issuer>${SP}</saml:Issuer><samlp:NameIDPolicy Format="${nameIdFormat}" AllowCreate="true"/></samlp:AuthnRequest>`
const encode = (xml) => deflateRawSync(Buffer.from(xml, 'utf8')).toString('base64')

const requests = [
  { reason: 'a plain request', xml: authnRequest(), fields: { id: '_a1b2c3d4e5f60718293a4b5c6d7e8f90', issuer: SP, destination: SSO, assertionConsumerServiceUrl: 'https://sp.example/saml/acs', assertionConsumerServiceIndex: null, forceAuthn: false, isPassive: false, nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent' } },
  { reason: 'ForceAuthn and IsPassive', xml: authnRequest({ extra: ' ForceAuthn="true" IsPassive="true"' }), fields: { id: '_a1b2c3d4e5f60718293a4b5c6d7e8f90', issuer: SP, destination: SSO, assertionConsumerServiceUrl: 'https://sp.example/saml/acs', assertionConsumerServiceIndex: null, forceAuthn: true, isPassive: true, nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent' } },
  { reason: 'an ACS index instead of a URL', xml: authnRequest({ acs: null, extra: ' AssertionConsumerServiceIndex="1"', nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress' }), fields: { id: '_a1b2c3d4e5f60718293a4b5c6d7e8f90', issuer: SP, destination: SSO, assertionConsumerServiceUrl: null, assertionConsumerServiceIndex: 1, forceAuthn: false, isPassive: false, nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress' } },
].map((c) => ({ ...c, SAMLRequest: encode(c.xml) }))

// HTTP-Redirect signatures: the signed octets use the values as encoded in the URL, in a fixed order.
const sigInput = (parts) => parts.filter(Boolean).join('&')
const signWith = (key, alg, input) => sign(alg === RSA_SHA1 ? 'sha1' : 'sha256', Buffer.from(input), createPrivateKey(key)).toString('base64')
const SAMLRequest = encodeURIComponent(requests[0].SAMLRequest)
const relay = encodeURIComponent('https://sp.example/app?x=1')
const alg = encodeURIComponent(RSA_SHA256)

function query({ relayState = relay, sigAlg = alg, key = SP_KEY, signedInput, order = 'normal', signAlg = RSA_SHA256 } = {}) {
  const input = signedInput ?? sigInput([`SAMLRequest=${SAMLRequest}`, relayState && `RelayState=${relayState}`, `SigAlg=${sigAlg}`])
  const sig = `Signature=${encodeURIComponent(signWith(key, signAlg, input))}`
  const parts = { req: `SAMLRequest=${SAMLRequest}`, rs: relayState && `RelayState=${relayState}`, alg: `SigAlg=${sigAlg}`, sig }
  return (order === 'normal' ? [parts.req, parts.rs, parts.alg, parts.sig] : [parts.alg, parts.sig, parts.rs, parts.req]).filter(Boolean).join('&')
}
const lowerHex = (s) => s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())

const signatures = [
  { reason: 'signed, with RelayState', query: query() },
  { reason: 'signed, without RelayState', query: query({ relayState: null }) },
  { reason: 'parameters in another order in the URL', query: query({ order: 'shuffled' }) },
  { reason: "signed over the URL's own encoding (lowercase hex), not a re-encoding", query: query({ relayState: lowerHex(relay), sigAlg: lowerHex(alg) }) },
  { reason: 'RelayState changed after signing', query: query().replace(relay, encodeURIComponent('https://evil.example/')), fails: true },
  { reason: 'signed by another key', query: query({ key: OTHER_KEY }), fails: true },
  { reason: 'rsa-sha1 is refused', query: query({ sigAlg: encodeURIComponent(RSA_SHA1), signAlg: RSA_SHA1 }), fails: true },
  { reason: 'the signature left out RelayState', query: query({ signedInput: sigInput([`SAMLRequest=${SAMLRequest}`, `SigAlg=${alg}`]) }), fails: true },
]

writeFileSync('spec/conformance/saml.json', JSON.stringify({
  description: "SAML as spec/saml.md says. 'requests': the HTTP-Redirect 'SAMLRequest' value (before URL encoding) inflates to 'xml', whose fields are 'fields'. 'signatures': the query string of an HTTP-Redirect request signed by the SP whose certificate is 'spCertificate'; it is accepted, or refused when 'fails'.",
  now: NOW,
  ssoUrl: SSO,
  spEntityId: SP,
  requests,
  spCertificate: SP_CERT,
  signatures,
}, null, 2) + '\n')
