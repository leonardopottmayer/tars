// Writes spec/conformance/webhooks.json. Run from the repository root: node spec/conformance/generators/webhooks.mjs
// Signatures come from a plain implementation over node:crypto, checked first against RFC 9421 Appendix B, RFC 9530
// Appendix D and the Standard Webhooks spec's own example; the script stops when one of them does not match.
// ECDSA and RSA-PSS sign with fresh randomness: the profileVerify cases that use them change on every run, and stay valid.
import { createHash, createHmac, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { writeFileSync } from 'node:fs'

// ---- Standard Webhooks ----

const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const sha256 = (s) => createHash('sha256').update(s).digest()
const v1 = (secret, id, ts, body) =>
  `v1,${b64(createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64')).update(`${id}.${ts}.${body}`).digest())}`
const edFromSeed = (seed) =>
  createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' })
const whpkOf = (whsk) =>
  `whpk_${b64(createPublicKey(edFromSeed(Buffer.from(whsk.slice(5), 'base64'))).export({ format: 'der', type: 'spki' }).subarray(12))}`
const v2a = (whsk, endpointId, id, ts, body) =>
  `v2a,${b64(sign(null, sha256(`${endpointId}.${id}.${ts}.${body}`), edFromSeed(Buffer.from(whsk.slice(5), 'base64'))))}`

// The Standard Webhooks spec's asymmetric example.
const sw = {
  endpointId: 'ep_2fVZdC8Kx9TR4ZoCqHWt3NnLgRb',
  id: 'msg_2KWPBgLlAfxdpx2AI54pPJ85f4W',
  timestamp: 1674087231,
  body: '{"type":"contact.created","timestamp":"2022-11-03T20:26:10.344522Z","data":{"id":"1f81eb52-5198-4599-803e-771906343485"}}',
  privateKey: 'whsk_4uKPjji/dhB8w6GW3YYDnIMYvXcdHrvH6lidTr4Z+EY=',
  publicKey: 'whpk_uWKK13PfwqyOgrqT0OrWKcS2uVD7e89+oUKnkoPjx7w=',
  signature: 'v2a,kG9XaxZjAEpKB8KeQQb5G1Xp73YH5Rf5gxoWe7cg1kYMiyspdtZXe9w+dAwKeOurAwxfqmlOG/QR4m9s37DzAg==',
}
if (whpkOf(sw.privateKey) !== sw.publicKey) throw new Error('Standard Webhooks public key does not match')
if (v2a(sw.privateKey, sw.endpointId, sw.id, sw.timestamp, sw.body) !== sw.signature)
  throw new Error('Standard Webhooks v2a example does not match')

// Tars' own test material: fixed bytes, so the file is reproducible.
const secret32 = `whsec_${b64(sha256('tars webhooks v1 secret'))}`
const secret24 = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw' // the Standard Webhooks JavaScript README's secret: 24 bytes
const secret64 = `whsec_${b64(Buffer.concat([sha256('tars webhooks 64 a'), sha256('tars webhooks 64 b')]))}`
const otherSecret = `whsec_${b64(sha256('tars webhooks another secret'))}`
const whsk = `whsk_${b64(sha256('tars webhooks v2a key'))}`
const whpk = whpkOf(whsk)
const otherWhsk = `whsk_${b64(sha256('tars webhooks another v2a key'))}`
const ENDPOINT = 'ep_orders'
const MSG = '0193e9a2-6c1f-7b3a-9d2e-5f4c3b2a1908'
const NOW = Date.UTC(2026, 11, 17, 13, 5) / 1000
const BODY = '{"type":"orders.order-paid","version":1,"timestamp":"2026-12-17T13:05:00Z","data":{"orderId":"42"}}'

const v1Cases = [
  { reason: 'a 32-byte secret', secret: secret32, id: MSG, timestamp: NOW, body: BODY },
  { reason: 'a 24-byte secret', secret: secret24, id: MSG, timestamp: NOW, body: BODY },
  { reason: 'a 64-byte secret', secret: secret64, id: MSG, timestamp: NOW, body: BODY },
  { reason: 'unicode in the body is signed as UTF-8', secret: secret32, id: MSG, timestamp: NOW, body: '{"data":{"name":"Conceição ✓"}}' },
  { reason: 'an empty body', secret: secret32, id: MSG, timestamp: NOW, body: '' },
].map((c) => ({ ...c, signature: v1(c.secret, c.id, c.timestamp, c.body) }))

const v2aCases = [
  { reason: "the Standard Webhooks spec's example", privateKey: sw.privateKey, publicKey: sw.publicKey, endpointId: sw.endpointId, id: sw.id, timestamp: sw.timestamp, body: sw.body },
  { reason: 'a Tars webhook', privateKey: whsk, publicKey: whpk, endpointId: ENDPOINT, id: MSG, timestamp: NOW, body: BODY },
].map((c) => ({ ...c, signature: v2a(c.privateKey, c.endpointId, c.id, c.timestamp, c.body) }))

const good = v1(secret32, MSG, NOW, BODY)
const goodA = v2a(whsk, ENDPOINT, MSG, NOW, BODY)
const sw1 = (reason, timestamp, signature, body = BODY, extra = {}) => ({
  reason, headers: { 'webhook-id': MSG, 'webhook-timestamp': String(timestamp), 'webhook-signature': signature }, body, ...extra,
})
const INVALID = 'Tars.Webhooks.InvalidSignature'
const RANGE = 'Tars.Webhooks.TimestampOutOfRange'
const swVerify = [
  sw1('a valid v1 signature', NOW, good),
  sw1('a valid v2a signature', NOW, goodA),
  sw1('rotation: one of several signatures verifies', NOW, `${v1(otherSecret, MSG, NOW, BODY)} ${good}`),
  sw1('an unknown version is ignored when another verifies', NOW, `v9,AAAA ${good}`),
  sw1('5 minutes in the past is still inside the tolerance', NOW - 300, v1(secret32, MSG, NOW - 300, BODY)),
  sw1('5 minutes in the future is still inside the tolerance', NOW + 300, v1(secret32, MSG, NOW + 300, BODY)),
  sw1('one second past the tolerance', NOW - 301, v1(secret32, MSG, NOW - 301, BODY), BODY, { fails: RANGE }),
  sw1('one second ahead of the tolerance', NOW + 301, v1(secret32, MSG, NOW + 301, BODY), BODY, { fails: RANGE }),
  sw1('the body changed', NOW, good, BODY.replace('42', '43'), { fails: INVALID }),
  sw1('the id changed', NOW, good, BODY, { headers: { 'webhook-id': 'another', 'webhook-timestamp': String(NOW), 'webhook-signature': good }, fails: INVALID }),
  sw1('signed with a key the receiver does not trust', NOW, v1(otherSecret, MSG, NOW, BODY), BODY, { fails: INVALID }),
  sw1('v2a signed for another endpoint', NOW, v2a(whsk, 'ep_other', MSG, NOW, BODY), BODY, { fails: INVALID }),
  sw1('v2a signed with an untrusted key', NOW, v2a(otherWhsk, ENDPOINT, MSG, NOW, BODY), BODY, { fails: INVALID }),
  sw1('only unknown versions', NOW, 'v9,AAAA', BODY, { fails: INVALID }),
  sw1('no comma in the signature', NOW, good.replace(',', ''), BODY, { fails: INVALID }),
  sw1('the timestamp is not a number', 'now', good, BODY, { fails: INVALID }),
  sw1('the signature header is missing', NOW, good, BODY, { headers: { 'webhook-id': MSG, 'webhook-timestamp': String(NOW) }, fails: INVALID }),
]

// ---- RFC 9530 content digests ----

const digest = (alg, body) => `${alg}=:${createHash(alg.replace('-', '')).update(body).digest('base64')}:`
if (digest('sha-512', '{"hello": "world"}') !== 'sha-512=:WZDPaVn/7XgHaAy8pmojAkGWoRx2UFChF41A2svX+TaPm+AbwAgBWnrIiYllu7BNNyealdVLvRwEmTHWXvJwew==:')
  throw new Error('RFC 9530 sha-512 does not match')
if (digest('sha-256', '{"hello": "world"}\n') !== 'sha-256=:RK/0qy18MlBSVnWgjwz6lZEWjP/lF5HF9bvEF8FabDg=:')
  throw new Error('RFC 9530 sha-256 does not match')
if (digest('sha-256', '') !== 'sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:') throw new Error('RFC 9530 empty does not match')

// ---- RFC 9421 ----

// RFC 9421, Appendix B.1: test keys, only for tests.
const KEYS = {
  'test-key-rsa-pss': { alg: 'rsa-pss-sha512', publicKey: '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAr4tmm3r20Wd/PbqvP1s2\n+QEtvpuRaV8Yq40gjUR8y2Rjxa6dpG2GXHbPfvMs8ct+Lh1GH45x28Rw3Ry53mm+\noAXjyQ86OnDkZ5N8lYbggD4O3w6M6pAvLkhk95AndTrifbIFPNU8PPMO7OyrFAHq\ngDsznjPFmTOtCEcN2Z1FpWgchwuYLPL+Wokqltd11nqqzi+bJ9cvSKADYdUAAN5W\nUtzdpiy6LbTgSxP7ociU4Tn0g5I6aDZJ7A8Lzo0KSyZYoA485mqcO0GVAdVw9lq4\naOT9v6d+nb4bnNkQVklLQ3fVAvJm+xdDOp9LCNCN48V2pnDOkFV6+U9nV5oyc6XI\n2wIDAQAB\n-----END PUBLIC KEY-----\n', privateKey: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADALBgkqhkiG9w0BAQoEggSqMIIEpgIBAAKCAQEAr4tmm3r20Wd/Pbqv\nP1s2+QEtvpuRaV8Yq40gjUR8y2Rjxa6dpG2GXHbPfvMs8ct+Lh1GH45x28Rw3Ry5\n3mm+oAXjyQ86OnDkZ5N8lYbggD4O3w6M6pAvLkhk95AndTrifbIFPNU8PPMO7Oyr\nFAHqgDsznjPFmTOtCEcN2Z1FpWgchwuYLPL+Wokqltd11nqqzi+bJ9cvSKADYdUA\nAN5WUtzdpiy6LbTgSxP7ociU4Tn0g5I6aDZJ7A8Lzo0KSyZYoA485mqcO0GVAdVw\n9lq4aOT9v6d+nb4bnNkQVklLQ3fVAvJm+xdDOp9LCNCN48V2pnDOkFV6+U9nV5oy\nc6XI2wIDAQABAoIBAQCUB8ip+kJiiZVKF8AqfB/aUP0jTAqOQewK1kKJ/iQCXBCq\npbo360gvdt05H5VZ/RDVkEgO2k73VSsbulqezKs8RFs2tEmU+JgTI9MeQJPWcP6X\naKy6LIYs0E2cWgp8GADgoBs8llBq0UhX0KffglIeek3n7Z6Gt4YFge2TAcW2WbN4\nXfK7lupFyo6HHyWRiYHMMARQXLJeOSdTn5aMBP0PO4bQyk5ORxTUSeOciPJUFktQ\nHkvGbym7KryEfwH8Tks0L7WhzyP60PL3xS9FNOJi9m+zztwYIXGDQuKM2GDsITeD\n2mI2oHoPMyAD0wdI7BwSVW18p1h+jgfc4dlexKYRAoGBAOVfuiEiOchGghV5vn5N\nRDNscAFnpHj1QgMr6/UG05RTgmcLfVsI1I4bSkbrIuVKviGGf7atlkROALOG/xRx\nDLadgBEeNyHL5lz6ihQaFJLVQ0u3U4SB67J0YtVO3R6lXcIjBDHuY8SjYJ7Ci6Z6\nvuDcoaEujnlrtUhaMxvSfcUJAoGBAMPsCHXte1uWNAqYad2WdLjPDlKtQJK1diCm\nrqmB2g8QE99hDOHItjDBEdpyFBKOIP+NpVtM2KLhRajjcL9Ph8jrID6XUqikQuVi\n4J9FV2m42jXMuioTT13idAILanYg8D3idvy/3isDVkON0X3UAVKrgMEne0hJpkPL\nFYqgetvDAoGBAKLQ6JZMbSe0pPIJkSamQhsehgL5Rs51iX4m1z7+sYFAJfhvN3Q/\nOGIHDRp6HjMUcxHpHw7U+S1TETxePwKLnLKj6hw8jnX2/nZRgWHzgVcY+sPsReRx\nNJVf+Cfh6yOtznfX00p+JWOXdSY8glSSHJwRAMog+hFGW1AYdt7w80XBAoGBAImR\nNUugqapgaEA8TrFxkJmngXYaAqpA0iYRA7kv3S4QavPBUGtFJHBNULzitydkNtVZ\n3w6hgce0h9YThTo/nKc+OZDZbgfN9s7cQ75x0PQCAO4fx2P91Q+mDzDUVTeG30mE\nt2m3S0dGe47JiJxifV9P3wNBNrZGSIF3mrORBVNDAoGBAI0QKn2Iv7Sgo4T/XjND\ndl2kZTXqGAk8dOhpUiw/HdM3OGWbhHj2NdCzBliOmPyQtAr770GITWvbAI+IRYyF\nS7Fnk6ZVVVHsxjtaHy1uJGFlaZzKR4AGNaUTOJMs6NadzCmGPAxNQQOCqoUjn4XR\nrOjr9w349JooGXhOxbu8nOxX\n-----END PRIVATE KEY-----\n' },
  'test-key-ecc-p256': { alg: 'ecdsa-p256-sha256', publicKey: '-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEqIVYZVLCrPZHGHjP17CTW0/+D9Lf\nw0EkjqF7xB4FivAxzic30tMM4GF+hR6Dxh71Z50VGGdldkkDXZCnTNnoXQ==\n-----END PUBLIC KEY-----\n', privateKey: '-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEIFKbhfNZfpDsW43+0+JjUr9K+bTeuxopu653+hBaXGA7oAoGCCqGSM49\nAwEHoUQDQgAEqIVYZVLCrPZHGHjP17CTW0/+D9Lfw0EkjqF7xB4FivAxzic30tMM\n4GF+hR6Dxh71Z50VGGdldkkDXZCnTNnoXQ==\n-----END EC PRIVATE KEY-----\n' },
  'test-key-ed25519': { alg: 'ed25519', publicKey: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAJrQLj5P/89iXES9+vFgrIy29clF9CC/oPPsw3c5D0bs=\n-----END PUBLIC KEY-----\n', privateKey: '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJ+DYvh6SEqVTm50DFtMDoQikTmiCqirVv9mWG9qfSnF\n-----END PRIVATE KEY-----\n' },
  'test-shared-secret': { alg: 'hmac-sha256', secret: 'uzvJfB4u3N0Jy4T7NZ75MDVcr8zSTInedJtkgcu46YW4XByzNJjxBdtjUkdJPBtbmHhIDi6pcl8jsasjlTMtDQ==' },
}

const formEncode = (s) =>
  encodeURIComponent(s).replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
const formDecode = (s) => decodeURIComponent(s.replace(/\+/g, ' '))

// A component as written in signature-input: '"@method"', '"@query-param";name="Pet"', '"content-type"'.
const parseComponent = (c) => {
  const m = /^"([^"]+)"(?:;name="([^"]*)")?$/.exec(c)
  if (!m) throw new Error(`unsupported component ${c}`)
  return { name: m[1], param: m[2] }
}
const componentValue = (msg, c) => {
  const { name, param } = parseComponent(c)
  const url = msg.url ? new URL(msg.url) : null
  const query = url ? (url.href.includes('?') ? url.href.slice(url.href.indexOf('?')).split('#')[0] : '?') : null
  switch (name) {
    case '@method': return msg.method
    case '@target-uri': return msg.url
    case '@authority': return url.host.toLowerCase()
    case '@scheme': return url.protocol.slice(0, -1)
    case '@request-target': return url.pathname + url.search
    case '@path': return url.pathname || '/'
    case '@query': return query
    case '@query-param': {
      const pairs = query.slice(1).split('&').filter(Boolean).map((p) => {
        const i = p.indexOf('=')
        return i < 0 ? [formDecode(p), ''] : [formDecode(p.slice(0, i)), formDecode(p.slice(i + 1))]
      })
      const matches = pairs.filter(([k]) => formEncode(k) === param)
      if (matches.length !== 1) throw new Error(`query parameter ${param} appears ${matches.length} times`)
      return formEncode(matches[0][1])
    }
    case '@status': return String(msg.status)
    default: {
      if (name.startsWith('@')) throw new Error(`unknown derived component ${name}`)
      const values = msg.headers.filter(([k]) => k.toLowerCase() === name).map(([, v]) => v.trim())
      if (values.length === 0) throw new Error(`field ${name} is missing`)
      return values.join(', ')
    }
  }
}
const signatureParams = (components, params) =>
  `(${components.join(' ')})` + params.map(([k, v]) => `;${k}=${typeof v === 'number' ? v : `"${v}"`}`).join('')
const signatureBase = (msg, components, params) =>
  [...components.map((c) => `${c}: ${componentValue(msg, c)}`), `"@signature-params": ${signatureParams(components, params)}`].join('\n')

const keyObjects = (id) => {
  const k = KEYS[id]
  return k.secret ? { secret: Buffer.from(k.secret, 'base64') } : { pub: createPublicKey(k.publicKey), priv: createPrivateKey(k.privateKey) }
}
const algSign = (alg, id, base) => {
  const k = keyObjects(id)
  switch (alg) {
    case 'ed25519': return sign(null, Buffer.from(base), k.priv)
    case 'hmac-sha256': return createHmac('sha256', k.secret).update(base).digest()
    case 'ecdsa-p256-sha256': return sign('sha256', Buffer.from(base), { key: k.priv, dsaEncoding: 'ieee-p1363' })
    case 'rsa-pss-sha512': return sign('sha512', Buffer.from(base), { key: k.priv, padding: 6, saltLength: 64 })
  }
}
const algVerify = (alg, id, base, sig) => {
  const k = keyObjects(id)
  switch (alg) {
    case 'ed25519': return verify(null, Buffer.from(base), k.pub, sig)
    case 'hmac-sha256': return createHmac('sha256', k.secret).update(base).digest().equals(sig)
    case 'ecdsa-p256-sha256': return verify('sha256', Buffer.from(base), { key: k.pub, dsaEncoding: 'ieee-p1363' }, sig)
    case 'rsa-pss-sha512': return verify('sha512', Buffer.from(base), { key: k.pub, padding: 6, saltLength: 64 }, sig)
  }
}

// RFC 9421, Appendix B.2: the test messages.
const testRequest = {
  method: 'POST',
  url: 'https://example.com/foo?param=Value&Pet=dog',
  headers: [
    ['Host', 'example.com'],
    ['Date', 'Tue, 20 Apr 2021 02:07:55 GMT'],
    ['Content-Type', 'application/json'],
    ['Content-Digest', 'sha-512=:WZDPaVn/7XgHaAy8pmojAkGWoRx2UFChF41A2svX+TaPm+AbwAgBWnrIiYllu7BNNyealdVLvRwEmTHWXvJwew==:'],
    ['Content-Length', '18'],
  ],
  body: '{"hello": "world"}',
}
const testResponse = {
  status: 200,
  headers: [
    ['Date', 'Tue, 20 Apr 2021 02:07:56 GMT'],
    ['Content-Type', 'application/json'],
    ['Content-Digest', 'sha-512=:mEWXIS7MaLRuGgxOBdODa3xqM1XdEvxoYhvlCFJ41QJgJc4GTsPp29l5oGX69wWdXymyU0rjJuahq4l5aGgfLQ==:'],
    ['Content-Length', '23'],
  ],
  body: '{"message": "good dog"}',
}
const rfc = [
  { label: 'sig-b21', message: 'test-request', keyid: 'test-key-rsa-pss', components: [], params: [['created', 1618884473], ['keyid', 'test-key-rsa-pss'], ['nonce', 'b3k2pp5k7z-50gnwp.yemd']],
    signature: 'd2pmTvmbncD3xQm8E9ZV2828BjQWGgiwAaw5bAkgibUopemLJcWDy/lkbbHAve4cRAtx31Iq786U7it++wgGxbtRxf8Udx7zFZsckzXaJMkA7ChG52eSkFxykJeNqsrWH5S+oxNFlD4dzVuwe8DhTSja8xxbR/Z2cOGdCbzR72rgFWhzx2VjBqJzsPLMIQKhO4DGezXehhWwE56YCE+O6c0mKZsfxVrogUvA4HELjVKWmAvtl6UnCh8jYzuVG5WSb/QEVPnP5TmcAnLH1g+s++v6d4s8m0gCw1fV5/SITLq9mhho8K3+7EPYTU8IU1bLhdxO5Nyt8C8ssinQ98Xw9Q==' },
  { label: 'sig-b22', message: 'test-request', keyid: 'test-key-rsa-pss', components: ['"@authority"', '"content-digest"', '"@query-param";name="Pet"'], params: [['created', 1618884473], ['keyid', 'test-key-rsa-pss'], ['tag', 'header-example']],
    signature: 'LjbtqUbfmvjj5C5kr1Ugj4PmLYvx9wVjZvD9GsTT4F7GrcQEdJzgI9qHxICagShLRiLMlAJjtq6N4CDfKtjvuJyE5qH7KT8UCMkSowOB4+ECxCmT8rtAmj/0PIXxi0A0nxKyB09RNrCQibbUjsLS/2YyFYXEu4TRJQzRw1rLEuEfY17SARYhpTlaqwZVtR8NV7+4UKkjqpcAoFqWFQh62s7Cl+H2fjBSpqfZUJcsIk4N6wiKYd4je2U/lankenQ99PZfB4jY3I5rSV2DSBVkSFsURIjYErOs0tFTQosMTAoxk//0RoKUqiYY8Bh0aaUEb0rQl3/XaVe4bXTugEjHSw==' },
  { label: 'sig-b23', message: 'test-request', keyid: 'test-key-rsa-pss', components: ['"date"', '"@method"', '"@path"', '"@query"', '"@authority"', '"content-type"', '"content-digest"', '"content-length"'], params: [['created', 1618884473], ['keyid', 'test-key-rsa-pss']],
    signature: 'bbN8oArOxYoyylQQUU6QYwrTuaxLwjAC9fbY2F6SVWvh0yBiMIRGOnMYwZ/5MR6fb0Kh1rIRASVxFkeGt683+qRpRRU5p2voTp768ZrCUb38K0fUxN0O0iC59DzYx8DFll5GmydPxSmme9v6ULbMFkl+V5B1TP/yPViV7KsLNmvKiLJH1pFkh/aYA2HXXZzNBXmIkoQoLd7YfW91kE9o/CCoC1xMy7JA1ipwvKvfrs65ldmlu9bpG6A9BmzhuzF8Eim5f8ui9eH8LZH896+QIF61ka39VBrohr9iyMUJpvRX2Zbhl5ZJzSRxpJyoEZAFL2FUo5fTIztsDZKEgM4cUA==' },
  { label: 'sig-b24', message: 'test-response', keyid: 'test-key-ecc-p256', components: ['"@status"', '"content-type"', '"content-digest"', '"content-length"'], params: [['created', 1618884473], ['keyid', 'test-key-ecc-p256']],
    signature: 'wNmSUAhwb5LxtOtOpNa6W5xj067m5hFrj0XQ4fvpaCLx0NKocgPquLgyahnzDnDAUy5eCdlYUEkLIj+32oiasw==' },
  { label: 'sig-b25', message: 'test-request', keyid: 'test-shared-secret', components: ['"date"', '"@authority"', '"content-type"'], params: [['created', 1618884473], ['keyid', 'test-shared-secret']],
    signature: 'pxcQw6G3AjtMBQjwo8XzkZf/bws5LelbaMk5rGIGtE8=' },
  { label: 'sig-b26', message: 'test-request', keyid: 'test-key-ed25519', components: ['"date"', '"@method"', '"@path"', '"@authority"', '"content-type"', '"content-length"'], params: [['created', 1618884473], ['keyid', 'test-key-ed25519']],
    signature: 'wqcAqbmYJ2ji2glfAMaRy4gruYYnx2nEFN2HN6jrnDnQCK1u02Gb04v9EDgwUPiu4A0w6vuQv5lIp5WPpBKRCw==' },
]
const messages = { 'test-request': testRequest, 'test-response': testResponse }
const rfcExamples = rfc.map((e) => {
  const base = signatureBase(messages[e.message], e.components, e.params)
  const alg = KEYS[e.keyid].alg
  if (!algVerify(alg, e.keyid, base, Buffer.from(e.signature, 'base64'))) throw new Error(`RFC 9421 ${e.label} does not verify`)
  const deterministic = alg === 'ed25519' || alg === 'hmac-sha256'
  if (deterministic && b64(algSign(alg, e.keyid, base)) !== e.signature) throw new Error(`RFC 9421 ${e.label} does not sign the same`)
  return {
    label: e.label, message: e.message, keyid: e.keyid, deterministic,
    signatureInput: `${e.label}=${signatureParams(e.components, e.params)}`,
    signatureBase: base,
    signature: `${e.label}=:${e.signature}:`,
  }
})

// RFC 9421, section 2.2: component values.
const getRequest = (url, headers = []) => ({ method: 'GET', url, headers })
const componentCases = [
  { message: getRequest('https://www.example.com/path?param=value'), component: '"@method"', value: 'GET' },
  { message: getRequest('https://www.example.com/path?param=value'), component: '"@target-uri"', value: 'https://www.example.com/path?param=value' },
  { message: getRequest('https://WWW.Example.com:443/path'), component: '"@authority"', value: 'www.example.com' },
  { message: getRequest('http://www.example.com:8080/path'), component: '"@authority"', value: 'www.example.com:8080' },
  { message: getRequest('http://www.example.com/path'), component: '"@scheme"', value: 'http' },
  { message: getRequest('https://www.example.com/path?param=value'), component: '"@request-target"', value: '/path?param=value' },
  { message: getRequest('https://www.example.com/path?param=value'), component: '"@path"', value: '/path' },
  { message: getRequest('https://www.example.com'), component: '"@path"', value: '/' },
  { message: getRequest('https://www.example.com/path?param=value&foo=bar&baz=bat%2Dman'), component: '"@query"', value: '?param=value&foo=bar&baz=bat%2Dman' },
  { message: getRequest('https://www.example.com/path'), component: '"@query"', value: '?' },
  { message: getRequest('https://www.example.com/path?param=value&foo=bar&baz=batman&qux='), component: '"@query-param";name="baz"', value: 'batman' },
  { message: getRequest('https://www.example.com/path?param=value&foo=bar&baz=batman&qux='), component: '"@query-param";name="qux"', value: '' },
  { message: getRequest('https://www.example.com/parameters?var=this%20is%20a%20big%0Amultiline%20value&bar=with+plus+whitespace&fa%C3%A7ade%22%3A%20=something'), component: '"@query-param";name="var"', value: 'this%20is%20a%20big%0Amultiline%20value' },
  { message: getRequest('https://www.example.com/parameters?var=this%20is%20a%20big%0Amultiline%20value&bar=with+plus+whitespace&fa%C3%A7ade%22%3A%20=something'), component: '"@query-param";name="bar"', value: 'with%20plus%20whitespace' },
  { message: getRequest('https://www.example.com/parameters?var=this%20is%20a%20big%0Amultiline%20value&bar=with+plus+whitespace&fa%C3%A7ade%22%3A%20=something'), component: '"@query-param";name="fa%C3%A7ade%22%3A%20"', value: 'something' },
  { message: getRequest('https://www.example.com/path?k=a~b*c%7E'), component: '"@query-param";name="k"', value: 'a%7Eb*c%7E' },
  { message: getRequest('https://www.example.com/path?a=1&a=2'), component: '"@query-param";name="a"', fails: true },
  { message: getRequest('https://www.example.com/path?a=1'), component: '"@query-param";name="b"', fails: true },
  { message: { status: 200, headers: [] }, component: '"@status"', value: '200' },
  { message: getRequest('https://www.example.com/', [['Cache-Control', 'max-age=60'], ['Cache-Control', '   must-revalidate']]), component: '"cache-control"', value: 'max-age=60, must-revalidate' },
  { message: getRequest('https://www.example.com/', [['X-Empty-Header', '']]), component: '"x-empty-header"', value: '' },
  { message: getRequest('https://www.example.com/'), component: '"x-missing"', fails: true },
].map((c) => {
  let value
  try { value = componentValue(c.message, c.component) } catch { value = undefined }
  if (c.fails ? value !== undefined : value !== c.value) throw new Error(`component case ${c.component} on ${c.message.url} gave ${value}`)
  return c
})

// The webhook profile.
const PROFILE = ['"@method"', '"@authority"', '"@path"', '"@query"', '"content-type"', '"content-digest"', '"webhook-id"']
const WEBHOOK_URL = 'https://hooks.example.com/tars/orders?source=tars'
const profileSign = (keyid, created, body = BODY, url = WEBHOOK_URL, id = MSG) => {
  const alg = KEYS[keyid].alg
  const headers = [['Content-Type', 'application/json'], ['Content-Digest', digest('sha-256', body)], ['webhook-id', id], ['webhook-timestamp', String(created)]]
  const params = [['created', created], ['keyid', keyid], ['alg', alg], ['tag', 'tars-webhook']]
  const base = signatureBase({ method: 'POST', url, headers }, PROFILE, params)
  const input = `webhook=${signatureParams(PROFILE, params)}`
  return { headers, base, input, signature: `webhook=:${b64(algSign(alg, keyid, base))}:` }
}
const profile = ['test-key-ed25519', 'test-shared-secret'].map((keyid) => {
  const s = profileSign(keyid, NOW)
  return {
    keyid, method: 'POST', url: WEBHOOK_URL, webhookId: MSG, created: NOW, body: BODY,
    headers: {
      'content-type': 'application/json', 'content-digest': digest('sha-256', BODY), 'webhook-id': MSG,
      'webhook-timestamp': String(NOW), 'signature-input': s.input, signature: s.signature,
    },
    signatureBase: s.base,
  }
})

// Verification of the profile: each case is a request a receiver gets at 'now' and either accepts or fails.
const asRequest = (s, overrides = {}) => ({
  method: 'POST', url: WEBHOOK_URL, body: BODY,
  headers: { ...Object.fromEntries(s.headers.map(([k, v]) => [k.toLowerCase(), v])), 'signature-input': s.input, signature: s.signature },
  ...overrides,
})
const withHeaders = (s, h) => { const r = asRequest(s); r.headers = { ...r.headers, ...h }; return r }
const ed = profileSign('test-key-ed25519', NOW)
const ecc = profileSign('test-key-ecc-p256', NOW)
const pss = profileSign('test-key-rsa-pss', NOW)
const fewer = (() => {
  const comps = PROFILE.filter((c) => c !== '"content-digest"')
  const params = [['created', NOW], ['keyid', 'test-key-ed25519'], ['alg', 'ed25519'], ['tag', 'tars-webhook']]
  const headers = [['Content-Type', 'application/json'], ['webhook-id', MSG], ['webhook-timestamp', String(NOW)]]
  const base = signatureBase({ method: 'POST', url: WEBHOOK_URL, headers }, comps, params)
  return { headers, input: `webhook=${signatureParams(comps, params)}`, signature: `webhook=:${b64(algSign('ed25519', 'test-key-ed25519', base))}:` }
})()
const withParams = (params) => {
  const headers = [['Content-Type', 'application/json'], ['Content-Digest', digest('sha-256', BODY)], ['webhook-id', MSG], ['webhook-timestamp', String(NOW)]]
  const base = signatureBase({ method: 'POST', url: WEBHOOK_URL, headers }, PROFILE, params)
  return { headers, input: `webhook=${signatureParams(PROFILE, params)}`, signature: `webhook=:${b64(algSign('ed25519', 'test-key-ed25519', base))}:` }
}
const profileVerify = [
  { reason: 'ed25519', request: asRequest(ed) },
  { reason: 'hmac-sha256', request: asRequest(profileSign('test-shared-secret', NOW)) },
  { reason: 'ecdsa-p256-sha256', request: asRequest(ecc) },
  { reason: 'rsa-pss-sha512', request: asRequest(pss) },
  { reason: 'created 5 minutes ago', request: asRequest(profileSign('test-key-ed25519', NOW - 300)) },
  { reason: 'created more than 5 minutes ago', request: asRequest(profileSign('test-key-ed25519', NOW - 301)), fails: RANGE },
  { reason: 'created more than 5 minutes ahead', request: asRequest(profileSign('test-key-ed25519', NOW + 301)), fails: RANGE },
  { reason: 'expired', request: asRequest(withParams([['created', NOW - 10], ['expires', NOW - 1], ['keyid', 'test-key-ed25519'], ['alg', 'ed25519'], ['tag', 'tars-webhook']])), fails: RANGE },
  { reason: 'not expired yet', request: asRequest(withParams([['created', NOW - 10], ['expires', NOW + 60], ['keyid', 'test-key-ed25519'], ['alg', 'ed25519'], ['tag', 'tars-webhook']])) },
  { reason: 'no created parameter', request: asRequest(withParams([['keyid', 'test-key-ed25519'], ['alg', 'ed25519'], ['tag', 'tars-webhook']])), fails: INVALID },
  { reason: 'no alg parameter: the key decides', request: asRequest(withParams([['created', NOW], ['keyid', 'test-key-ed25519'], ['tag', 'tars-webhook']])) },
  { reason: 'the body changed: the digest no longer matches', request: asRequest(ed, { body: BODY.replace('42', '43') }), fails: INVALID },
  { reason: 'the path changed', request: asRequest(ed, { url: 'https://hooks.example.com/tars/other?source=tars' }), fails: INVALID },
  { reason: 'the scheme changed (a TLS-terminating proxy): still valid', request: asRequest(ed, { url: WEBHOOK_URL.replace('https:', 'http:') }) },
  { reason: 'the webhook id changed', request: withHeaders(ed, { 'webhook-id': 'another' }), fails: INVALID },
  { reason: 'content-digest not covered', request: asRequest(fewer), fails: INVALID },
  { reason: 'the alg parameter names another algorithm than the key', request: asRequest(withParams([['created', NOW], ['keyid', 'test-key-ed25519'], ['alg', 'hmac-sha256'], ['tag', 'tars-webhook']])), fails: INVALID },
  { reason: 'an unknown keyid', request: withHeaders(ed, { 'signature-input': ed.input.replace('test-key-ed25519', 'unknown-key') }), fails: INVALID },
  { reason: 'the label is not in signature', request: withHeaders(ed, { signature: ed.signature.replace('webhook=', 'other=') }), fails: INVALID },
  { reason: 'a component with the sf parameter', request: withHeaders(ed, { 'signature-input': ed.input.replace('"content-type"', '"content-type";sf') }), fails: INVALID },
  { reason: 'no signature headers', request: withHeaders(ed, { 'signature-input': undefined, signature: undefined }), fails: INVALID },
]
for (const c of profileVerify) for (const k of Object.keys(c.request.headers)) if (c.request.headers[k] === undefined) delete c.request.headers[k]

// ---- Delivery ----

const outcome = (status) =>
  status >= 200 && status < 300 ? 'delivered' : status === 410 ? 'disable' : 'retry'
const deliveryOutcomes = [
  { status: 200 }, { status: 202 }, { status: 204 }, { status: 299 }, { status: 301 }, { status: 302 }, { status: 400 },
  { status: 401 }, { status: 404 }, { status: 410 }, { status: 413 }, { status: 429, retryAfter: '120' }, { status: 500 },
  { status: 502 }, { status: 503, retryAfter: '3600' }, { status: 504 }, { status: null, reason: 'no answer within the timeout' },
].map((c) => ({ ...c, outcome: c.status === null ? 'retry' : outcome(c.status) }))
const SCHEDULE = [0, 5, 300, 1800, 7200, 18000, 36000, 50400, 72000, 86400]
// The next attempt after a failed one: the scheduled delay, or Retry-After when it says later. null: no more attempts.
const nextAttempt = [
  { failedAttempt: 1, delaySeconds: 5 },
  { failedAttempt: 2, delaySeconds: 300 },
  { failedAttempt: 3, retryAfter: '120', delaySeconds: 1800 },
  { failedAttempt: 3, retryAfter: '3600', delaySeconds: 3600 },
  { failedAttempt: 2, retryAfter: 'Wed, 17 Dec 2026 14:05:00 GMT', failedAt: NOW, delaySeconds: 3600 },
  { failedAttempt: 2, retryAfter: 'soon', delaySeconds: 300 },
  { failedAttempt: 9, delaySeconds: 86400 },
  { failedAttempt: 10, delaySeconds: null },
]
for (const c of nextAttempt) {
  const scheduled = c.failedAttempt < SCHEDULE.length ? SCHEDULE[c.failedAttempt] : null
  let after = null
  if (c.retryAfter !== undefined) {
    if (/^\d+$/.test(c.retryAfter)) after = Number(c.retryAfter)
    else if (!Number.isNaN(Date.parse(c.retryAfter))) after = Date.parse(c.retryAfter) / 1000 - c.failedAt
  }
  const expected = scheduled === null ? null : Math.max(scheduled, after ?? 0)
  if (expected !== c.delaySeconds) throw new Error(`next attempt after ${c.failedAttempt} gave ${expected}`)
}

writeFileSync('spec/conformance/webhooks.json', JSON.stringify({
  description: "Webhooks as spec/webhooks.md says. Strings are UTF-8; bodies are signed as their UTF-8 bytes. 'standardWebhooks': 'v1' and 'v2a' give the signature of each body; 'verify' cases are checked at unix time 'now' by a receiver that trusts 'secrets' and 'publicKeys', for the endpoint 'endpointId', and either accept or fail with the code in 'fails'. 'httpSignatures': 'keys' are RFC 9421's test keys (PEM, or a base64 HMAC secret); 'rfcExamples' are Appendix B.2 over 'messages' (headers as [name, value] in order): rebuild 'signatureBase' from 'signatureInput', verify 'signature', and when 'deterministic' sign it again to the same value; 'components' give the value of one component, or fail; 'profile' is the webhook profile signed at 'created': the headers to send and the signature base; 'profileVerify' cases are checked at 'now' with every key in 'keys' trusted. 'contentDigests' give RFC 9530 values. 'delivery': the outcome of each status, and the delay before the next attempt after a failed one (null: no more), without jitter.",
  standardWebhooks: {
    v1: v1Cases,
    v2a: v2aCases,
    verify: { now: NOW, endpointId: ENDPOINT, secrets: [secret32], publicKeys: [whpk], toleranceSeconds: 300, cases: swVerify },
  },
  httpSignatures: {
    keys: KEYS,
    messages,
    rfcExamples,
    components: componentCases,
    profile,
    profileVerify: { now: NOW, label: 'webhook', toleranceSeconds: 300, requiredComponents: PROFILE, cases: profileVerify },
  },
  contentDigests: [
    { body: '{"hello": "world"}', algorithm: 'sha-512', value: digest('sha-512', '{"hello": "world"}') },
    { body: '{"hello": "world"}', algorithm: 'sha-256', value: digest('sha-256', '{"hello": "world"}') },
    { body: '{"hello": "world"}\n', algorithm: 'sha-256', value: digest('sha-256', '{"hello": "world"}\n') },
    { body: '', algorithm: 'sha-256', value: digest('sha-256', '') },
    { body: BODY, algorithm: 'sha-256', value: digest('sha-256', BODY) },
  ],
  delivery: { timeoutSeconds: 15, maxAttempts: 10, scheduleSeconds: SCHEDULE, outcomes: deliveryOutcomes, nextAttempt },
}, null, 2) + '\n')
console.log('spec/conformance/webhooks.json written')
