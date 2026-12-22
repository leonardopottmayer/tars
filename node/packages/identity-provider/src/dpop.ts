import { calculateJwkThumbprint, decodeProtectedHeader, type JWK, jwtVerify, importJWK } from 'jose'
import { base64url, sha256 } from './hashing.js'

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
