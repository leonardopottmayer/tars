import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose'

export const AUDIENCE = 'orders-api'

/**
 * A local token issuer, as spec/tokens.md describes one: ES256 keys, OpenID Connect Discovery and a JWKS. `sign` issues
 * access tokens; `rotate` starts signing with a new key, published next to the old one.
 */
export async function startIssuer() {
  let current = await newKey('key-1')
  const published = [current]
  let jwksFetches = 0
  const server = createServer((req, res) => {
    const base = `http://localhost:${(server.address() as AddressInfo).port}`
    if (req.url === '/.well-known/openid-configuration')
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ issuer: base, jwks_uri: `${base}/jwks` }))
    if (req.url === '/jwks') {
      jwksFetches++
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: published.map((k) => k.jwk) }))
    }
    res.writeHead(404).end()
  }).listen(0)
  await new Promise((r) => server.once('listening', r))
  const issuer = `http://localhost:${(server.address() as AddressInfo).port}`

  return {
    issuer,
    get jwksFetches() {
      return jwksFetches
    },
    /** An access token for `sub`, valid for an hour; `claims` and `header` override the defaults. */
    sign: (claims: JWTPayload = {}, header: { typ?: string; kid?: string } = {}) =>
      new SignJWT({ iss: issuer, aud: AUDIENCE, sub: 'user-1', client_id: 'orders-web', jti: randomBytes(16).toString('hex'), ...claims })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: current.kid, ...header })
        .setIssuedAt()
        .setExpirationTime(typeof claims.exp === 'number' ? claims.exp : '1h')
        .sign(current.privateKey),
    rotate: async () => {
      current = await newKey(`key-${published.length + 1}`)
      published.push(current)
    },
    close: () => server.close(),
  }
}

async function newKey(kid: string) {
  const { privateKey, publicKey } = await generateKeyPair('ES256')
  return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' } }
}
