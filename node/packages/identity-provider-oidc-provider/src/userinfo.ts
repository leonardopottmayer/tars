import type { X509Certificate } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { clientCertificates, verifyDpopProof } from '@leonardopottmayer/tars-identity-provider'
import { type JWTPayload, jwtVerify } from 'jose'
import type { TarsAdapter } from './adapter.js'
import { CLAIMS } from './constants.js'
import type { OwnKeys } from './keys.js'
import type { IdentityProviderOptions } from './options.js'

export function userinfoHandler(
  options: IdentityProviderOptions,
  { ownKeys, replays, grants, certificateOf }: {
    ownKeys: OwnKeys
    replays: TarsAdapter
    grants: TarsAdapter
    certificateOf: (req: IncomingMessage) => X509Certificate | undefined
  },
) {
  const { issuer } = options
  // panva's UserInfo refuses a token with an audience, and every token here has one. The token is read from the
  // Authorization header only.
  const userinfo = async (req: IncomingMessage, res: ServerResponse) => {
    const fail = (status: number, error: string, description: string) =>
      void res
        .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'www-authenticate': `Bearer error="${error}"` })
        .end(JSON.stringify({ error, error_description: description }))

    const [scheme = '', token] = (req.headers.authorization ?? '').split(' ')
    if (!token || !/^(bearer|dpop)$/i.test(scheme)) return fail(401, 'invalid_token', 'An access token is required.')

    let claims: JWTPayload & { cnf?: { jkt?: string; 'x5t#S256'?: string } }
    try {
      claims = (await jwtVerify(token, ownKeys, { issuer, typ: 'at+jwt', algorithms: ['ES256'] })).payload
    } catch {
      return fail(401, 'invalid_token', 'The access token is not valid.')
    }

    if (claims.cnf?.jkt) {
      const proof = await verifyDpopProof(String(req.headers.dpop ?? ''), { method: req.method!, url: new URL('/connect/userinfo', issuer).href, accessToken: token })
      if (!/^dpop$/i.test(scheme) || !proof.valid || proof.jkt !== claims.cnf.jkt) return fail(401, 'invalid_dpop_proof', 'The DPoP proof does not match the token.')
      if (!(await replays.insertOnce(proof.jti, {}, 120))) return fail(401, 'invalid_dpop_proof', 'The DPoP proof was used already.')
    }

    const presented = claims.cnf?.['x5t#S256'] ? certificateOf(req) : undefined
    if (claims.cnf?.['x5t#S256'] && (!presented || clientCertificates.thumbprint(presented) !== claims.cnf['x5t#S256']))
      return fail(401, 'invalid_token', 'The token is bound to another certificate.')

    const scopes = String(claims.scope ?? '').split(' ')
    if (!scopes.includes('openid')) return fail(403, 'insufficient_scope', 'The access token lacks the openid scope.')

    // A revoked consent closes UserInfo at once: the user's grant to the client must still stand. A token from token
    // exchange (with `act`) stands on the token it was exchanged for, checked then, as in Tars for .NET.
    if (!claims.act && !(await grants.existsFor(String(claims.sub), String(claims.client_id))))
      return fail(401, 'invalid_token', 'The access token was revoked.')

    const account = await options.findAccount(String(claims.sub))
    if (!account) return fail(401, 'invalid_token', 'The user no longer exists.')

    const allowed = new Set(scopes.flatMap((s) => CLAIMS[s] ?? []))
    const body = Object.fromEntries(Object.entries({ ...account, sub: claims.sub }).filter(([k, v]) => allowed.has(k) && v !== undefined && v !== null))
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body))
  }

  return userinfo
}
