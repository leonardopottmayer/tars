import type { IncomingMessage, ServerResponse } from 'node:http'
import { PROBLEM_CONTENT_TYPE, problem } from '@leonardopottmayer/tars-core'
import type { Authenticator } from '@leonardopottmayer/tars-user-context'
import type { JWTPayload } from 'jose'
import type Provider from 'oidc-provider'
import type { TarsAdapter } from './adapter.js'
import { interactionId, OIDC_SCOPES, STANDARD_SCOPES } from './constants.js'
import { readJson } from './http.js'
import type { IdentityProviderOptions } from './options.js'

/** `/connect/interactions/{id}[/login|consent|abort]`: what the application's login and consent pages call. */
export function interactionsHandler(provider: Provider, options: IdentityProviderOptions, consents: TarsAdapter) {
  const catalog = new Map(Object.entries(STANDARD_SCOPES))
  for (const s of options.scopes ?? []) catalog.set(s.name, s.description)

  const interactions = async (req: IncomingMessage, res: ServerResponse, id: string, action: string | undefined) => {
    const reply = (status: number, body: unknown, type = 'application/json') =>
      void res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }).end(JSON.stringify(body))

    const fail = (status: number, code: string, detail: string) => reply(status, problem({ status, code, detail }), PROBLEM_CONTENT_TYPE)
    let interaction: Awaited<ReturnType<Provider['interactionDetails']>>

    try {
      interaction = await provider.interactionDetails(req, res)
    } catch {
      return fail(404, 'Tars.IdentityProvider.InteractionNotFound', 'The interaction does not exist, expired, or belongs to another browser.')
    }

    if (interactionId(interaction.uid) !== id || (action === undefined) !== (req.method === 'GET'))
      return fail(404, 'Tars.IdentityProvider.InteractionNotFound', 'The interaction does not exist, expired, or belongs to another browser.')

    const params = interaction.params as Record<string, string | string[] | undefined>
    const requested = String(params.scope ?? '').split(' ').filter(Boolean)
    const details = interaction.prompt.details as { missingOIDCScope?: string[]; missingResourceScopes?: Record<string, string[]> }
    const finish = async (result: Record<string, unknown>) =>
      reply(200, { redirectTo: await provider.interactionResult(req, res, result, { mergeWithLastSubmission: !('error' in result) }) })

    if (action === undefined) {
      const client = await provider.Client.find(String(params.client_id))
      const newScopes = [...new Set([...(details.missingOIDCScope ?? []), ...Object.values(details.missingResourceScopes ?? {}).flat()])]

      return reply(200, {
        id,
        prompt: interaction.prompt.name,
        client: { client_id: params.client_id, client_name: client?.clientName, client_uri: client?.clientUri, logo_uri: client?.logoUri },
        scopes: requested.map((name) => ({ name, description: catalog.get(name) ?? name })),
        newScopes,
        resources: [params.resource ?? []].flat(),
      })
    }

    if (action === 'abort') return finish({ error: 'access_denied', error_description: 'The user refused.' })

    if (action === 'login') {
      let user: Awaited<ReturnType<Authenticator>>
      try {
        user = await options.authenticate((name) => [req.headers[name.toLowerCase()]].flat()[0])
      } catch {
        user = undefined
      }

      if (!user) return fail(401, 'Tars.IdentityProvider.LoginRequired', 'Sign in to the application first.')

      const claims = user.claims as JWTPayload & { auth_time?: number; amr?: string[] }

      return finish({ login: { accountId: user.id, ts: claims.auth_time ?? claims.iat, amr: claims.amr } })
    }

    const body = await readJson(req)
    const granted = Array.isArray(body?.scopes) ? body.scopes.map(String) : []

    if (granted.some((s: string) => !requested.includes(s)))
      return fail(400, 'Tars.IdentityProvider.InvalidScopes', 'A granted scope was not requested.')

    const accountId = interaction.session!.accountId
    const clientId = String(params.client_id)
    const grant = (interaction.grantId && (await provider.Grant.find(interaction.grantId))) || new provider.Grant({ accountId, clientId })
    grant.addOIDCScope(granted.filter((s: string) => OIDC_SCOPES.includes(s)).join(' '))

    for (const [indicator, missing] of Object.entries(details.missingResourceScopes ?? {}))
      grant.addResourceScope(indicator, missing.filter((s) => granted.includes(s)).join(' '))

    const grantId = await grant.save()
    const remembered = (await consents.find(`${accountId} ${clientId}`)) as { scopes?: string[] } | undefined
    await consents.upsert(`${accountId} ${clientId}`, { scopes: [...new Set([...(remembered?.scopes ?? []), ...granted])] }, 365 * 24 * 3600)

    return finish({ consent: { grantId } })
  }

  return interactions
}
