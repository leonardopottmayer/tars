import { createPrivateKey, createPublicKey, type KeyObject, randomBytes } from 'node:crypto'
import { exportJWK, type JWK, SignJWT } from 'jose'
import type { AuthenticationResult } from './authentication.js'

export interface IssuedToken {
  accessToken: string
  jti: string
  /** Seconds since the epoch. */
  expiresAt: number
}

export interface SigningKey {
  kid: string
  /** PEM (PKCS#8 or SEC1) of a P-256 key: the key that signs. Exactly one key has it. */
  privateKeyPem?: string
  /** PEM of a public key still published while the tokens it signed expire (rotation). */
  publicKeyPem?: string
}

export interface TokenIssuerOptions {
  /** `iss`; an absolute URL when other services discover the keys from it. */
  issuer: string
  /** `aud`: the services the tokens are for. */
  audience: string | string[]
  /** `client_id`. Default `tars`. */
  clientId?: string
  /** ES256 keys (default algorithm): one signs, the others are only published. */
  keys?: SigningKey[]
  /** HS256 instead, for one service that issues and verifies its own tokens: at least 32 bytes. No discovery. */
  secret?: string
  /** Access token lifetime, in seconds. Default 900 (15 minutes). */
  accessTokenLifetime?: number
}

export interface TokenIssuer {
  /** Signs an access token as spec/tokens.md says (`typ: at+jwt`, `client_id`, `jti`, `iat`, `nbf`, `exp`). */
  issue(result: AuthenticationResult): Promise<IssuedToken>
  /** The public keys, as a JWK Set. Empty with HS256. */
  jwks(): { keys: JWK[] }
  /** The OpenID Connect Discovery document: `issuer` and `jwks_uri`. */
  discovery(): { issuer: string; jwks_uri: string }
}

export const JWKS_PATH = '/.well-known/jwks.json'
export const DISCOVERY_PATH = '/.well-known/openid-configuration'

/** Issues access tokens. Checks its keys at once: a bad or missing key fails here, not on the first sign-in. */
export async function tokenIssuer(options: TokenIssuerOptions): Promise<TokenIssuer> {
  const { issuer, audience, clientId = 'tars', keys = [], secret, accessTokenLifetime = 900 } = options
  if (!(accessTokenLifetime > 0)) throw new TypeError('accessTokenLifetime must be positive.')

  let signing: { kid?: string; alg: string; key: KeyObject | Uint8Array }
  const published: JWK[] = []

  if (secret !== undefined) {
    const bytes = new TextEncoder().encode(secret)
    if (bytes.length < 32) throw new TypeError('The HS256 secret must be at least 32 bytes in UTF-8.')
    signing = { alg: 'HS256', key: bytes }
  } else {
    let signer: typeof signing | undefined
    for (const k of keys) {
      if (!k.kid) throw new TypeError('Every signing key needs a kid.')
      if (published.some((p) => p.kid === k.kid)) throw new TypeError(`The kid '${k.kid}' appears twice.`)

      const pem = k.privateKeyPem ?? k.publicKeyPem
      if (!pem) throw new TypeError(`Key '${k.kid}' needs a privateKeyPem or a publicKeyPem.`)

      const key = k.privateKeyPem ? createPrivateKey(pem) : createPublicKey(pem)
      if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new TypeError(`Key '${k.kid}' is not a P-256 key; ES256 needs P-256.`)

      if (k.privateKeyPem) {
        if (signer) throw new TypeError('Only one key may have a privateKeyPem: the key that signs.')
        signer = { kid: k.kid, alg: 'ES256', key }
      }

      published.push({ ...(await exportJWK(key.type === 'public' ? key : createPublicKey(key))), kid: k.kid, use: 'sig', alg: 'ES256' })
    }

    if (!signer) throw new TypeError('One key needs a privateKeyPem (`openssl ecparam -name prime256v1 -genkey -noout`), or pass an HS256 secret.')

    signing = signer
  }

  return {
    async issue(result) {
      const now = Math.floor(Date.now() / 1000)
      const jti = randomBytes(16).toString('hex')
      const expiresAt = now + accessTokenLifetime
      const accessToken = await new SignJWT({
        ...result.claims,
        sub: result.subject,
        client_id: clientId,
        jti,
        ...(result.sessionVersion === undefined ? {} : { sv: result.sessionVersion }),
      })
        .setProtectedHeader({ alg: signing.alg, typ: 'at+jwt', ...(signing.kid ? { kid: signing.kid } : {}) })
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt(now)
        .setNotBefore(now)
        .setExpirationTime(expiresAt)
        .sign(signing.key)

      return { accessToken, jti, expiresAt }
    },
    jwks: () => ({ keys: published }),
    discovery() {
      if (secret !== undefined) throw new TypeError('Discovery needs ES256: whoever can verify an HS256 token could also issue one.')
      return { issuer, jwks_uri: issuer.replace(/\/$/, '') + JWKS_PATH }
    },
  }
}
