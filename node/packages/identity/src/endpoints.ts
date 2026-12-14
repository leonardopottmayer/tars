import { PROBLEM_CONTENT_TYPE, problemFor, TarsError } from '@leonardopottmayer/tars-core'
import { currentUser, readCookie } from '@leonardopottmayer/tars-user-context'
import {
  type AuthenticationResult,
  DISCOVERY_PATH,
  JWKS_PATH,
  type MagicLinks,
  type RefreshTokens,
  type RevocationStore,
  type TokenIssuer,
} from './index.js'

type Resolve<A extends unknown[]> = (...args: A) => Promise<AuthenticationResult | undefined>

/** How tokens reach the client (the same modes as .NET's `TokenDeliveryMode`). */
export interface DeliveryOptions {
  /**
   * `header` (default): `Authorization` and `X-Refresh-Token` response headers. `cookie`: HttpOnly cookies. `body`:
   * `{ access_token, refresh_token, expires_at, token_type }`. `hybrid`: cookies for a browser, headers for the rest,
   * told by `X-Client-Type` (`web` or `api`) or by how the request itself came authenticated.
   */
  mode?: 'header' | 'cookie' | 'body' | 'hybrid'
  accessCookie?: string
  refreshCookie?: string
  cookiePath?: string
  /** The refresh cookie's path, to send it only to the refresh endpoint. Default `cookiePath`. */
  refreshCookiePath?: string
  sameSite?: 'Strict' | 'Lax' | 'None'
  /** Default true. */
  secure?: boolean
  refreshHeader?: string
  clientTypeHeader?: string
}

export interface IdentityEndpointsOptions {
  issuer: TokenIssuer
  /** Without it, sign-ins give no refresh token and there is no refresh endpoint. */
  refresh?: RefreshTokens
  /** `POST {base}/sign-in/password` with `{ username, password }`: the application checks the password. */
  password?: Resolve<[{ username: string; password: string }]>
  /** `POST {base}/sign-in/api-key` with the key in `X-Api-Key` (`apiKeyHeader`). */
  apiKey?: Resolve<[string]>
  apiKeyHeader?: string
  /** `POST {base}/sign-in/magic-link/request` with `{ target, returnUrl? }`, then `.../consume` with `{ token }`. */
  magicLink?: {
    links: MagicLinks
    /** Sends `url` (the link) to `target`, by email or any other channel. */
    send(target: string, url: string, expiresAt: Date): Promise<void>
    /** The user the consumed payload (`{ target, returnUrl? }`) belongs to. */
    resolve: Resolve<[Record<string, unknown>]>
    /** Where the link points; the token goes in the `tokenParameter` query parameter (default `token`). */
    baseUrl: string
    tokenParameter?: string
  }
  /** On refresh: the user again (a role changed, an account locked); `undefined` refuses. Default: same subject and claims. */
  onRefresh?: Resolve<[string, Record<string, unknown>]>
  /** On sign-out, before tokens are revoked. */
  onSignOut?: (subject: string) => Promise<void>
  /** Sign-out revokes the access token's `jti` (and with `sessionVersion`, every session of the user). */
  revocation?: { store: RevocationStore; sessionVersion?: boolean }
  delivery?: DeliveryOptions
  /** Default `/identity`. */
  basePath?: string
  /** Absolute origins a `returnUrl` may point to, besides local paths. */
  allowedReturnUrlOrigins?: string[]
  /** Serve discovery and the JWKS at the issuer URL's path. Default true with ES256. */
  discovery?: boolean
}

export interface IdentityEndpoints {
  /** Answers a request to one of its routes; `undefined` for any other request. */
  handle(request: Request): Promise<Response | undefined>
  /** The routes it answers, for frameworks that register routes one by one (Fastify). */
  routes: readonly { method: 'GET' | 'POST'; path: string }[]
}

const LIMITS = { username: 256, password: 1024, target: 512, returnUrl: 2048, apiKey: 512 }
const invalid = (detail: string) => new TarsError('validation', { detail })
const refused = () => new TarsError('unauthorized', { detail: 'Authentication failed.' })
const json = (body: unknown, headers: Headers = new Headers()) => {
  headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), { status: 200, headers })
}

/**
 * The sign-in endpoints of .NET's `MapTarsIdentityEndpoints`, same paths and bodies, as a Fetch API handler: sign-in
 * by password, API key and magic link, refresh and sign-out, each only when its flow is configured, plus discovery and
 * the JWKS. Mount it after the user context (sign-out needs the user); rate-limit the paths with your framework.
 */
export function identityEndpoints(options: IdentityEndpointsOptions): IdentityEndpoints {
  const { issuer, refresh, revocation, magicLink, basePath = '/identity', allowedReturnUrlOrigins = [], apiKeyHeader = 'x-api-key' } = options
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
  const base = basePath.replace(/\/$/, '')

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

  const allowedReturnUrl = (url: string) => {
    if (url.startsWith('/')) return url.length === 1 || (url[1] !== '/' && url[1] !== '\\')
    try {
      const { protocol, origin } = new URL(url)
      return (protocol === 'https:' || protocol === 'http:') && allowedReturnUrlOrigins.some((o) => o.replace(/\/$/, '').toLowerCase() === origin.toLowerCase())
    } catch {
      return false
    }
  }
  const body = async (request: Request): Promise<Record<string, unknown>> => {
    try {
      const value: unknown = await request.json()
      return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value : undefined)
  const tooLong = (name: string, value: string | undefined, max: number) => {
    if (value && value.length > max) throw invalid(`${name} cannot exceed ${max} characters.`)
  }

  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const post = (path: string, handler: (request: Request) => Promise<Response>) => routes.set(`POST ${base}/${path}`, handler)

  const { password, apiKey } = options
  if (password)
    post('sign-in/password', async (request) => {
      const b = await body(request)
      const username = text(b.username)
      const pass = text(b.password)
      if (!username || !pass) throw invalid('Username and Password are required.')
      tooLong('Username', username, LIMITS.username)
      tooLong('Password', pass, LIMITS.password)
      const result = await password({ username, password: pass })
      if (!result) throw refused()
      return issue(request, result)
    })
  if (apiKey)
    post('sign-in/api-key', async (request) => {
      const key = text(request.headers.get(apiKeyHeader))
      if (!key) throw invalid(`${apiKeyHeader} header is required.`)
      tooLong('API key', key, LIMITS.apiKey)
      const result = await apiKey(key)
      if (!result) throw refused()
      return issue(request, result)
    })
  if (magicLink) {
    post('sign-in/magic-link/request', async (request) => {
      const b = await body(request)
      const target = text(b.target)
      const returnUrl = text(b.returnUrl)
      if (!target) throw invalid('Target is required.')
      tooLong('Target', target, LIMITS.target)
      tooLong('ReturnUrl', returnUrl, LIMITS.returnUrl)
      if (returnUrl && !allowedReturnUrl(returnUrl)) throw invalid('ReturnUrl must be a local path or an allowed origin.')
      const { token, expiresAt } = await magicLink.links.issue({ target, ...(returnUrl ? { returnUrl } : {}) })
      const url = new URL(magicLink.baseUrl)
      url.searchParams.set(magicLink.tokenParameter ?? 'token', token)
      await magicLink.send(target, url.toString(), expiresAt)
      return json({ message: 'Magic link sent.', expiresAt: expiresAt.toISOString() })
    })
    post('sign-in/magic-link/consume', async (request) => {
      const token = text((await body(request)).token) ?? text(new URL(request.url).searchParams.get('token'))
      if (!token) throw invalid('Token is required.')
      const payload = await magicLink.links.consume(token)
      const result = payload && (await magicLink.resolve(payload))
      if (!result) throw refused()
      return issue(request, result)
    })
  }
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

  let discovery: ReturnType<TokenIssuer['discovery']> | undefined
  try {
    discovery = options.discovery === false ? undefined : issuer.discovery()
  } catch (error) {
    if (options.discovery) throw error
  }
  if (discovery) {
    const path = new URL(discovery.issuer).pathname.replace(/\/$/, '')
    const doc = discovery
    routes.set(`GET ${path}${DISCOVERY_PATH}`, async () => json(doc))
    routes.set(`GET ${path}${JWKS_PATH}`, async () => {
      const response = json(issuer.jwks())
      response.headers.set('content-type', 'application/jwk-set+json')
      return response
    })
  }

  return {
    routes: [...routes.keys()].map((key) => {
      const [method, path] = key.split(' ') as ['GET' | 'POST', string]
      return { method, path }
    }),
    async handle(request) {
      const { pathname } = new URL(request.url)
      const route = routes.get(`${request.method} ${pathname}`)
      if (!route) return undefined
      try {
        return await route(request)
      } catch (error) {
        const problem = problemFor(error, { instance: pathname })
        const headers = new Headers({ 'content-type': PROBLEM_CONTENT_TYPE })
        if (problem.status === 401) headers.set('www-authenticate', 'Bearer')
        return new Response(JSON.stringify(problem), { status: problem.status, headers })
      }
    },
  }
}
