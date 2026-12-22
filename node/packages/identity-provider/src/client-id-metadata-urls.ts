/** Which `client_id` values name a Client ID Metadata Document, and which of those are accepted. */
export const clientIdMetadataUrls = {
  isMetadataDocumentClientId: (clientId: string) => clientId.startsWith('https://'),
  /** Absolute https, a path other than `/`, no fragment, no user info, no dot segments, the default port, at most 2048 characters. */
  isValid(url: string) {
    if (url.length > 2048 || !url.startsWith('https://') || url.includes('#')) return false

    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return false
    }

    if (parsed.username || parsed.password || parsed.port || url.slice(8).split(/[/?]/)[0]!.includes('@')) return false

    // URL removes dot segments on parsing, so they are looked for in the raw path.
    const slash = url.indexOf('/', 8)
    const rawPath = slash < 0 ? '' : url.slice(slash).split('?')[0]!

    return rawPath.length > 1 && !rawPath.split('/').some((s) => s === '.' || s === '..')
  },
}
