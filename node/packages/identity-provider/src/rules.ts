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
  /**
   * Whether the subject is `subjectDn` (RFC 4514), attribute by attribute, values case-insensitively, so order, escaping
   * and spacing don't matter. Attribute names are those of RFC 4514 (and SERIALNUMBER, E); any other is named by its OID.
   */
  subjectMatches(certificate: X509Certificate, subjectDn: string) {
    // Node writes the subject escaped as RFC 2253 says, one RDN a line, the attributes of a multi-valued one joined by +.
    const expected = attributesOf(subjectDn, ',;')
    return expected !== undefined && attributesOf(certificate.subject, '\n') === expected
  },
}

// RFC 4514, section 3, and the names certificates commonly carry, as OpenSSL writes them too.
const ATTRIBUTE_OIDS: Record<string, string> = {
  CN: '2.5.4.3', L: '2.5.4.7', ST: '2.5.4.8', O: '2.5.4.10', OU: '2.5.4.11', C: '2.5.4.6', STREET: '2.5.4.9',
  DC: '0.9.2342.19200300.100.1.25', UID: '0.9.2342.19200300.100.1.1', SERIALNUMBER: '2.5.4.5',
  E: '1.2.840.113549.1.9.1', EMAILADDRESS: '1.2.840.113549.1.9.1',
}

/**
 * The attributes of a distinguished name, as sorted `OID=VALUE` lines, or `undefined` when it names an attribute it
 * can't. RDNs end at an unescaped separator, the attributes of a multi-valued RDN at an unescaped `+`, the type at the
 * first `=`. Escapes (`\,`, `\\`, `\C3\A9`) are undone, values trimmed and upper-cased.
 */
function attributesOf(dn: string, separators: string) {
  const attributes: string[] = []
  let type = ''
  let value: number[] | undefined
  let known = true
  const end = () => {
    const name = type.trim()
    if (name && value) {
      const oid = /^[\d.]+$/.test(name) ? name : ATTRIBUTE_OIDS[name.toUpperCase()]
      known &&= oid !== undefined
      attributes.push(`${oid}=${Buffer.from(value).toString('utf8').trim().toUpperCase()}`)
    }
    type = ''
    value = undefined
  }
  const chars = Array.from(dn) // by code point
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!
    if (c === '\\' && i + 1 < chars.length) {
      const hex = chars.slice(i + 1, i + 3).join('')
      const bytes = /^[0-9a-f]{2}$/i.test(hex) ? [parseInt(hex, 16)] : [...Buffer.from(chars[i + 1]!)]
      i += /^[0-9a-f]{2}$/i.test(hex) ? 2 : 1
      if (value) value.push(...bytes)
      else type += Buffer.from(bytes).toString('utf8')
    } else if (c === '=' && !value) value = []
    else if (c === '+' || separators.includes(c)) end()
    else if (value) value.push(...Buffer.from(c))
    else type += c
  }
  end()
  return known ? attributes.sort().join('\n') : undefined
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
