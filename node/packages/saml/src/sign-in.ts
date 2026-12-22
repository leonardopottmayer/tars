import { randomBytes } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type { TarsAdapter } from '@leonardopottmayer/tars-identity-provider-oidc-provider'
import { PATHS, SAML_NAME_ID_FORMATS } from './constants.js'
import type { SamlOptions, SamlServiceProvider } from './options.js'
import { post, refuse } from './pages.js'
import type { ResponseBuilder } from './response.js'

/** A request waiting for the user to sign in, kept by `state` between `/saml/sso` and `/saml/callback`. */
export interface Pending {
  sp: string
  acs: string
  requestId?: string
  relayState?: string
  nameIdFormat: string
}

/** The sign-in through the provider's authorization flow: `begin` sends the user there, `finish` reads the way back. */
export function signInFlow(
  options: Pick<SamlOptions, 'findAccount'>,
  { provider, issuer, sps, pending, response, now }: {
    provider: SamlOptions['provider']
    issuer: string
    sps: Map<string, SamlServiceProvider>
    pending: TarsAdapter
    response: ResponseBuilder
    now: () => number
  },
) {
  const begin = async (res: ServerResponse, p: Pending, prompt?: 'login' | 'none') => {
    const sp = sps.get(p.sp)!
    const allowed = sp.nameIdFormat ?? SAML_NAME_ID_FORMATS.persistent

    if (p.nameIdFormat !== allowed && p.nameIdFormat !== SAML_NAME_ID_FORMATS.unspecified)
      return post(res, p.acs, response(p, sp, { error: ['Requester', 'InvalidNameIDPolicy'] }), p.relayState)

    p.nameIdFormat = allowed
    const state = randomBytes(16).toString('hex')
    await pending.upsert(state, { ...p }, 600)
    const query = new URLSearchParams({
      client_id: sp.entityId, response_type: 'code', redirect_uri: issuer + PATHS.callback, scope: 'openid', state,
      // The code is read in place, never exchanged: PKCE is there because the provider wants it on every request.
      code_challenge: randomBytes(32).toString('base64url'), code_challenge_method: 'S256', ...(prompt ? { prompt } : {}),
    })

    res.writeHead(303, { location: `/connect/authorize?${query}` }).end()
  }

  const finish = async (res: ServerResponse, url: URL) => {
    const state = url.searchParams.get('state') ?? ''
    const p = (await pending.find(state)) as Pending | undefined
    if (!p) return refuse(res, 'unknown or expired sign-in')

    await pending.destroy(state)
    const sp = sps.get(p.sp)!
    const fail = (error: [string, string]) => post(res, p.acs, response(p, sp, { error }), p.relayState)
    const error = url.searchParams.get('error')
    if (error) return fail(['Responder', error === 'access_denied' ? 'AuthnFailed' : error === 'login_required' || error === 'interaction_required' ? 'NoPassive' : 'RequestDenied'])

    const code = await provider.AuthorizationCode.find(url.searchParams.get('code') ?? '')
    if (!code?.accountId || code.clientId !== sp.entityId) return refuse(res, 'invalid code')

    await code.destroy()
    const claims = await options.findAccount(code.accountId)
    if (!claims) return fail(['Responder', 'RequestDenied'])

    const nameId = p.nameIdFormat === SAML_NAME_ID_FORMATS.emailAddress ? claims.email : code.accountId
    if (typeof nameId !== 'string') return fail(['Responder', 'InvalidNameIDPolicy'])

    post(res, p.acs, response(p, sp, { nameId, authTime: code.authTime ?? Math.floor(now() / 1000), amr: code.amr ?? [], claims }), p.relayState)
  }

  return { begin, finish }
}
