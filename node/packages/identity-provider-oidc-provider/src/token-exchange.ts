import { type JWTPayload, jwtVerify } from 'jose'
import type Provider from 'oidc-provider'
import { errors } from 'oidc-provider'
import { ACCESS_TOKEN_TYPE, TOKEN_EXCHANGE } from './constants.js'
import type { OwnKeys } from './keys.js'
import type { ResourceServer } from './resources.js'

/** The token exchange grant (RFC 8693): an access token of this provider for one to another resource. */
export function registerTokenExchange(
  provider: Provider,
  { issuer, ownKeys, defaultResource, resourceServer }: { issuer: string; ownKeys: OwnKeys; defaultResource: string; resourceServer: ResourceServer },
) {
  provider.registerGrantType(
    TOKEN_EXCHANGE,
    async (ctx) => {
      const { params, client } = ctx.oidc as unknown as { params: Record<string, string | undefined>; client: InstanceType<Provider['Client']> }
      const verify = async (token: string | undefined, name: string) => {
        try {
          return (await jwtVerify(token ?? '', ownKeys, { issuer, typ: 'at+jwt', algorithms: ['ES256'] })).payload
        } catch {
          throw new errors.InvalidGrant(`${name} is not a valid access token of this provider.`)
        }
      }

      if (params.subject_token_type !== ACCESS_TOKEN_TYPE) throw new errors.InvalidRequest(`subject_token_type must be ${ACCESS_TOKEN_TYPE}.`)

      const subject = await verify(params.subject_token, 'subject_token')
      const actor = params.actor_token ? await verify(params.actor_token, 'actor_token') : undefined
      // panva has already put the default resource in `resource` when the request named none.
      const target = params.audience && params.resource === defaultResource ? params.audience : String(params.resource)
      const info = resourceServer(target)
      const held = String(subject.scope ?? '').split(' ')
      const asked = params.scope ? params.scope.split(' ') : held
      const scope = asked.filter((s) => held.includes(s) && info.scope.split(' ').includes(s)).join(' ')
      const act: JWTPayload = { client_id: client.clientId, ...(actor ? { sub: actor.sub } : {}), ...(subject.act ? { act: subject.act } : {}) }
      const token = new ctx.oidc.provider.AccessToken({
        accountId: subject.sub,
        client,
        gty: 'token_exchange',
        scope: scope || undefined,
        extra: { act, auth_time: subject.auth_time, amr: subject.amr },
      } as never)

      token.resourceServer = new ctx.oidc.provider.ResourceServer(target, info)
      ctx.oidc.entity('AccessToken', token)
      const value = await token.save()
      ctx.body = { access_token: value, issued_token_type: ACCESS_TOKEN_TYPE, token_type: token.tokenType, expires_in: token.expiration, scope: token.scope }
    },
    ['subject_token', 'subject_token_type', 'actor_token', 'actor_token_type', 'resource', 'audience', 'scope'],
  )
}
