import { createHash, randomInt, timingSafeEqual, X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import { calculateJwkThumbprint, decodeProtectedHeader, type JWK, jwtVerify, importJWK } from 'jose'

const base64url = (bytes: Buffer) => bytes.toString('base64url')
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest()

/** PKCE (RFC 7636) with `S256`, the only method spec/identity-provider.md accepts. */
export const pkce = {
  /** Whether the verifier is 43 to 128 characters of `A-Z a-z 0-9 - . _ ~`. */
  isValidVerifier: (verifier: string | undefined): verifier is string => !!verifier && /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier),
  /** BASE64URL(SHA-256(ASCII(verifier))). */
  challenge: (verifier: string) => base64url(sha256(Buffer.from(verifier, 'ascii'))),
  /** Whether the verifier is valid and answers the challenge, compared in constant time. */
  verify(verifier: string | undefined, challenge: string) {
    if (!pkce.isValidVerifier(verifier)) return false
    const a = Buffer.from(pkce.challenge(verifier))
    const b = Buffer.from(challenge)
    return a.length === b.length && timingSafeEqual(a, b)
  },
}

const loopback = (value: string): URL | undefined => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const ip = isIP(host)
  const isLoopback = ip === 4 ? host.startsWith('127.') : ip === 6 && (host === '::1' || host === '0:0:0:0:0:0:0:1')
  return url.protocol === 'http:' && isLoopback ? url : undefined
}

/** Redirect URIs as spec/identity-provider.md says: exact match, the port ignored only on loopback IP literals. */
export const redirectUris = {
  matches(registered: string, requested: string) {
    if (registered === requested) return true
    // RFC 8252, section 7.3: a native app listens on any free port of the loopback interface.
    const r = loopback(registered)
    const q = loopback(requested)
    if (!r || !q || r.hostname !== q.hostname) return false
    const withoutPort = (raw: string, url: URL) => (url.port ? raw.replace(`:${url.port}`, '') : raw)
    return withoutPort(registered, r) === withoutPort(requested, q)
  },
  /** Whether a client may register `uri`: https, loopback http, or a private-use scheme with a dot. */
  isRegistrable(uri: string) {
    if (uri.includes('#') || uri.includes('*')) return false
    let url: URL
    try {
      url = new URL(uri)
    } catch {
      return false
    }
    if (url.protocol === 'https:') return true
    if (url.protocol === 'http:') return !!loopback(uri)
    return url.protocol.slice(0, -1).includes('.')
  },
}

/** Which `client_id` values name a Client ID Metadata Document, and which of those are accepted. */
export const clientIdMetadataUrls = {
  isMetadataDocumentClientId: (clientId: string) => clientId.startsWith('https://'),
  /** Absolute https, a path other than `/`, no fragment, no user info, no dot segments, the default port, at most 2048 characters. */
  isValid(url: string) {
    if (url.length > 2048 || !url.startsWith('https://') || url.includes('#')) return false
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return false
    }
    if (parsed.username || parsed.password || parsed.port || url.slice(8).split(/[/?]/)[0]!.includes('@')) return false
    // URL removes dot segments on parsing, so they are looked for in the raw path.
    const slash = url.indexOf('/', 8)
    const rawPath = slash < 0 ? '' : url.slice(slash).split('?')[0]!
    return rawPath.length > 1 && !rawPath.split('/').some((s) => s === '.' || s === '..')
  },
}

/** Device flow user codes (RFC 8628, section 6.1): 8 characters with no vowels, shown as `XXXX-XXXX`. */
export const deviceUserCodes = {
  alphabet: 'BCDFGHJKLMNPQRSTVWXZ',
  length: 8,
  generate: () => Array.from({ length: 8 }, () => deviceUserCodes.alphabet[randomInt(deviceUserCodes.alphabet.length)]).join(''),
  display: (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code),
  /** What the user typed, uppercased with everything outside the alphabet removed. */
  normalize: (input: string) => [...input.toUpperCase()].filter((c) => deviceUserCodes.alphabet.includes(c)).join(''),
}

export type DpopProofResult = { valid: true; jkt: string; jti: string } | { valid: false; error: string }

/**
 * Checks a DPoP proof (RFC 9449) as spec/identity-provider.md says: `typ` `dpop+jwt`, ES256, the public key in `jwk`,
 * `htm`, `htu` (without query and fragment), `iat` within `lifetime` seconds either way, and `ath` when it goes with
 * `accessToken`. The `jti` replay check is the caller's: it needs state every instance shares.
 */
export async function verifyDpopProof(
  proof: string,
  request: { method: string; url: string; now?: number; lifetime?: number; accessToken?: string },
): Promise<DpopProofResult> {
  const fail = (error: string): DpopProofResult => ({ valid: false, error })
  const { method, url, now = Math.floor(Date.now() / 1000), lifetime = 60, accessToken } = request
  let header: ReturnType<typeof decodeProtectedHeader>
  try {
    header = decodeProtectedHeader(proof)
  } catch {
    return fail('The DPoP proof is not a JWT.')
  }
  if (header.typ !== 'dpop+jwt') return fail("The DPoP proof's typ is not dpop+jwt.")
  const jwk = header.jwk as JWK | undefined
  if (!jwk || typeof jwk !== 'object') return fail('The DPoP proof has no jwk.')
  if ('d' in jwk) return fail("The DPoP proof's jwk holds a private key.")
  let payload: Record<string, unknown>
  try {
    ;({ payload } = await jwtVerify(proof, await importJWK(jwk, 'ES256'), { algorithms: ['ES256'], typ: 'dpop+jwt' }))
  } catch {
    return fail("The DPoP proof's signature does not verify with its jwk.")
  }
  if (typeof payload.jti !== 'string' || !payload.jti) return fail('The DPoP proof has no jti.')
  if (payload.htm !== method) return fail("The DPoP proof's htm is not the request's method.")
  if (typeof payload.htu !== 'string' || target(payload.htu) !== target(url)) return fail("The DPoP proof's htu is not the request's URL.")
  if (typeof payload.iat !== 'number' || Math.abs(now - payload.iat) > lifetime) return fail("The DPoP proof's iat is outside the accepted window.")
  if (accessToken !== undefined && payload.ath !== base64url(sha256(Buffer.from(accessToken, 'ascii'))))
    return fail("The DPoP proof's ath is not the access token's hash.")
  return { valid: true, jkt: await calculateJwkThumbprint(jwk, 'sha256'), jti: payload.jti }
}

// htu is compared without query and fragment (RFC 9449, section 4.3); URL lowercases scheme and host.
const target = (value: string) => {
  try {
    const u = new URL(value)
    return `${u.protocol}//${u.host}${u.pathname}`
  } catch {
    return undefined
  }
}

/** Client certificates for mutual TLS (RFC 8705) and the RFC 9440 `Client-Cert` header a reverse proxy forwards. */
export const clientCertificates = {
  headerName: 'client-cert',
  /** BASE64URL(SHA-256(DER)): the `x5t#S256` confirmation of a certificate-bound token. */
  thumbprint: (certificate: X509Certificate) => base64url(sha256(certificate.raw)),
  /** The certificate in a `Client-Cert` value (`:base64:`), or `undefined`. */
  fromHeader(value: string | undefined) {
    if (!value || value.length < 3 || !value.startsWith(':') || !value.endsWith(':')) return undefined
    try {
      return new X509Certificate(Buffer.from(value.slice(1, -1), 'base64'))
    } catch {
      return undefined
    }
  },
  /** Whether the subject is `subjectDn` (RFC 4514), attribute by attribute, values case-insensitively. */
  subjectMatches(certificate: X509Certificate, subjectDn: string) {
    const normalize = (pairs: string[]) =>
      pairs
        .map((p) => p.split('='))
        .filter((p) => p.length >= 2)
        .map(([k, ...v]) => `${k!.trim().toUpperCase()}=${v.join('=').trim().toUpperCase()}`)
        .sort()
        .join('\n')
    // ponytail: splits on unescaped commas only; a DN with escaped '+' (multi-valued RDNs) is compared as one value.
    return normalize(certificate.subject.split('\n')) === normalize(subjectDn.split(/(?<!\\),/))
  },
}

/** Where the metadata of an issuer (RFC 8414, OpenID Connect Discovery) and of a resource (RFC 9728) are. */
export const metadataUrls = {
  authorizationServer: (issuer: string) => inserted(issuer, '/.well-known/oauth-authorization-server'),
  openIdConfiguration: (issuer: string) => issuer.replace(/\/$/, '') + '/.well-known/openid-configuration',
  protectedResource: (resource: string) => inserted(resource, '/.well-known/oauth-protected-resource'),
}

const inserted = (url: string, wellKnown: string) => {
  const u = new URL(url)
  return `${u.protocol}//${u.host}${wellKnown}${u.pathname.replace(/\/$/, '')}`
}
