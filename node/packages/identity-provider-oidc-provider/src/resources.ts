import { errors } from 'oidc-provider'
import { CLAIMS } from './constants.js'
import type { IdentityProviderOptions } from './options.js'

/** The resource servers a token may be for: the configured ones and the default audience's. */
export function resourceServers(options: Pick<IdentityProviderOptions, 'scopes' | 'resources'>, defaultAudience: string) {
  // A token for any resource carries the granted OIDC scopes too, so it opens UserInfo.
  const resources = new Map((options.resources ?? []).map((r) => [r.uri, [...r.scopes, ...Object.keys(CLAIMS)]]))
  // panva wants a resource indicator to be an absolute URI, and the default audience (`tars`) needn't be one.
  const defaultResource = URL.canParse(defaultAudience) ? defaultAudience : `urn:tars:audience:${defaultAudience}`
  resources.set(defaultResource, [...(options.scopes ?? []).map((s) => s.name), ...Object.keys(CLAIMS)])

  const resourceServer = (indicator: string) => {
    const scopes = resources.get(indicator)
    if (!scopes) throw new errors.InvalidTarget(`${indicator} is not a resource this provider knows.`)
    return { scope: scopes.join(' '), audience: indicator === defaultResource ? defaultAudience : indicator, accessTokenTTL: 900, accessTokenFormat: 'jwt' as const, jwt: { sign: { alg: 'ES256' as const } } }
  }

  return { defaultResource, resourceServer }
}

export type ResourceServer = ReturnType<typeof resourceServers>['resourceServer']
