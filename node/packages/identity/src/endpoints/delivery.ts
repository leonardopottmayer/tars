import { readCookie } from '@leonardopottmayer/tars-user-context'
import type { AuthenticationResult } from '../authentication.js'
import type { DeliveryOptions, IdentityEndpointsOptions } from './options.js'
import { json } from './requests.js'

/** How issued tokens reach the client: `d` is the delivery options with their defaults, `issue` signs a user in. */
export function tokenDelivery(options: Pick<IdentityEndpointsOptions, 'issuer' | 'refresh' | 'delivery'>) {
  const { issuer, refresh } = options
  const d = {
    mode: 'header',
    accessCookie: 'tars.at',
    refreshCookie: 'tars.rt',
    cookiePath: '/',
    sameSite: 'Lax',
    secure: true,
    refreshHeader: 'x-refresh-token',
    clientTypeHeader: 'x-client-type',
    ...options.delivery,
  } as Required<Omit<DeliveryOptions, 'refreshCookiePath'>> & Pick<DeliveryOptions, 'refreshCookiePath'>

  const cookie = (name: string, value: string, path: string, expires: Date) =>
    `${name}=${encodeURIComponent(value)}; Path=${path}; Expires=${expires.toUTCString()}; HttpOnly${d.secure ? '; Secure' : ''}; SameSite=${d.sameSite}`

  const effectiveMode = (request: Request): 'header' | 'cookie' | 'body' => {
    if (d.mode !== 'hybrid') return d.mode

    const client = request.headers.get(d.clientTypeHeader)?.toLowerCase()
    if (client === 'api') return 'header'
    if (client === 'web') return 'cookie'
    if (request.headers.has('authorization')) return 'header'

    return readCookie(request.headers.get('cookie'), d.accessCookie) ? 'cookie' : 'header'
  }

  async function issue(request: Request, result: AuthenticationResult, withRefresh = true): Promise<Response> {
    const issued = await issuer.issue(result)
    const rt = refresh && withRefresh ? await refresh.issue(result.subject, result.claims) : undefined
    const headers = new Headers({ 'cache-control': 'no-store' })

    switch (effectiveMode(request)) {
      case 'body':
        return json({ access_token: issued.accessToken, refresh_token: rt?.token ?? null, expires_at: issued.expiresAt, token_type: 'Bearer' }, headers)
      case 'cookie':
        headers.append('set-cookie', cookie(d.accessCookie, issued.accessToken, d.cookiePath, new Date(issued.expiresAt * 1000)))
        if (rt) headers.append('set-cookie', cookie(d.refreshCookie, rt.token, d.refreshCookiePath ?? d.cookiePath, rt.expiresAt))
        break
      default:
        headers.set('authorization', `Bearer ${issued.accessToken}`)
        if (rt) headers.set(d.refreshHeader, rt.token)
    }

    return json({ message: 'Signed in.', expiresAt: issued.expiresAt }, headers)
  }

  return { d, issue }
}

export type TokenDelivery = ReturnType<typeof tokenDelivery>

/** Registers a `POST {base}/{path}` route. */
export type Post = (path: string, handler: (request: Request) => Promise<Response>) => void
