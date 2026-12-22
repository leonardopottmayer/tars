import { isIP } from 'node:net'

const loopback = (value: string): URL | undefined => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }

  const host = url.hostname.replace(/^\[|\]$/g, '')
  const ip = isIP(host)
  const isLoopback = ip === 4 ? host.startsWith('127.') : ip === 6 && (host === '::1' || host === '0:0:0:0:0:0:0:1')

  return url.protocol === 'http:' && isLoopback ? url : undefined
}

/** Redirect URIs as spec/identity-provider.md says: exact match, the port ignored only on loopback IP literals. */
export const redirectUris = {
  matches(registered: string, requested: string) {
    if (registered === requested) return true

    // RFC 8252, section 7.3: a native app listens on any free port of the loopback interface.
    const r = loopback(registered)
    const q = loopback(requested)
    if (!r || !q || r.hostname !== q.hostname) return false

    const withoutPort = (raw: string, url: URL) => (url.port ? raw.replace(`:${url.port}`, '') : raw)

    return withoutPort(registered, r) === withoutPort(requested, q)
  },
  /** Whether a client may register `uri`: https, loopback http, or a private-use scheme with a dot. */
  isRegistrable(uri: string) {
    if (uri.includes('#') || uri.includes('*')) return false

    let url: URL
    try {
      url = new URL(uri)
    } catch {
      return false
    }

    if (url.protocol === 'https:') return true
    if (url.protocol === 'http:') return !!loopback(uri)

    return url.protocol.slice(0, -1).includes('.')
  },
}
