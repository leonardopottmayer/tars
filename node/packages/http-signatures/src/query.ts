import { HttpSignatureError } from './message.js'

const formDecode = (s: string) => {
  const spaced = s.replace(/\+/g, ' ')
  try {
    return decodeURIComponent(spaced)
  } catch {
    return spaced
  }
}

/** The application/x-www-form-urlencoded percent-encode set: every UTF-8 byte but `A-Z a-z 0-9 * - . _`. */
const formEncode = (s: string) =>
  [...Buffer.from(s, 'utf8')]
    .map((b) => (/[A-Za-z0-9*\-._]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, '0')}`))
    .join('')

/** The value of the query parameter `name`, which must appear exactly once, form-encoded as `@query-param` writes it. */
export function queryParam(query: string, name: string): string {
  const matches = query
    .slice(1)
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf('=')
      return i < 0 ? [formDecode(pair), ''] : [formDecode(pair.slice(0, i)), formDecode(pair.slice(i + 1))]
    })
    .filter(([n]) => formEncode(n!) === name)

  if (matches.length !== 1) throw new HttpSignatureError(`The query parameter ${name} appears ${matches.length} times; it must appear once.`)

  return formEncode(matches[0]![1]!)
}
