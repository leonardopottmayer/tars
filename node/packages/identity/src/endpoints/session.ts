import { TarsError } from '@leonardopottmayer/tars-core'
import { currentUser, readCookie } from '@leonardopottmayer/tars-user-context'
import type { IdentityEndpointsOptions } from './options.js'
import type { Post, TokenDelivery } from './delivery.js'
import { invalid, json, refused, text } from './requests.js'

/** `refresh` (with refresh tokens) and `sign-out`. */
export function sessionRoutes(options: IdentityEndpointsOptions, post: Post, { d, issue }: TokenDelivery) {
  const { refresh, revocation } = options
  if (refresh)
    post('refresh', async (request) => {
      const token = text(request.headers.get(d.refreshHeader)) ?? readCookie(request.headers.get('cookie'), d.refreshCookie)
      if (!token) throw invalid('Refresh token is required.')

      const consumed = await refresh.consume(token)
      if (!consumed) throw refused()

      const { subject, claims } = consumed.payload
      const result = options.onRefresh ? await options.onRefresh(subject, claims) : { subject, claims }
      if (!result) throw refused()

      return issue(request, result, consumed.rotate)
    })

  post('sign-out', async (request) => {
    const user = currentUser()
    if (!user) throw new TarsError('unauthorized')

    await options.onSignOut?.(user.id)
    const rt = text(request.headers.get(d.refreshHeader)) ?? readCookie(request.headers.get('cookie'), d.refreshCookie)
    if (rt && refresh) await refresh.revoke(rt)

    const { jti, exp } = user.claims
    if (revocation && typeof jti === 'string' && typeof exp === 'number') await revocation.store.revokeJti(jti, new Date(exp * 1000))
    if (revocation?.sessionVersion) await revocation.store.incrementSessionVersion(user.id)

    const headers = new Headers()
    if (d.mode === 'cookie' || d.mode === 'hybrid')
      for (const [name, path] of [
        [d.accessCookie, d.cookiePath],
        [d.refreshCookie, d.refreshCookiePath ?? d.cookiePath],
      ])
        headers.append('set-cookie', `${name}=; Path=${path}; Max-Age=0; HttpOnly${d.secure ? '; Secure' : ''}; SameSite=${d.sameSite}`)

    return json({ message: 'Signed out.' }, headers)
  })
}
