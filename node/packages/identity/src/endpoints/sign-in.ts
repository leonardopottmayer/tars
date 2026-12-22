import type { IdentityEndpointsOptions } from './options.js'
import type { Post, TokenDelivery } from './delivery.js'
import { body, invalid, json, LIMITS, refused, text, tooLong } from './requests.js'

/** `sign-in/password`, `sign-in/api-key` and `sign-in/magic-link/...`, each when its flow is configured. */
export function signInRoutes(options: IdentityEndpointsOptions, post: Post, { issue }: TokenDelivery) {
  const { magicLink, allowedReturnUrlOrigins = [], apiKeyHeader = 'x-api-key' } = options
  const allowedReturnUrl = (url: string) => {
    if (url.startsWith('/')) return url.length === 1 || (url[1] !== '/' && url[1] !== '\\')
    try {
      const { protocol, origin } = new URL(url)
      return (protocol === 'https:' || protocol === 'http:') && allowedReturnUrlOrigins.some((o) => o.replace(/\/$/, '').toLowerCase() === origin.toLowerCase())
    } catch {
      return false
    }
  }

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
}
