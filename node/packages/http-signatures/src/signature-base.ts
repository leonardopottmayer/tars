import { HttpSignatureError, type HttpSignatureInput, type HttpSignatureMessage } from './message.js'
import { queryParam } from './query.js'

/** The value without the label: the inner list and its parameters, as `@signature-params` has it. */
export const serializeInput = (input: HttpSignatureInput): string =>
  `(${input.components.join(' ')})` +
  input.parameters.map(([k, v]) => (typeof v === 'string' ? `;${k}="${v}"` : `;${k}=${v}`)).join('')

/** The RFC 9421 signature base (section 2.5): one line per covered component, then `@signature-params`, no final LF. */
export function signatureBase(message: HttpSignatureMessage, input: HttpSignatureInput): string {
  if (new Set(input.components).size !== input.components.length)
    throw new HttpSignatureError('A component is covered twice.')

  const lines = input.components.map((c) => `${c}: ${componentValue(message, c)}\n`)
  const base = `${lines.join('')}"@signature-params": ${serializeInput(input)}`
  if (!/^[\x00-\x7f]*$/.test(base)) throw new HttpSignatureError('The signature base is not ASCII.')

  return base
}

const COMPONENT = /^"([^"]+)"(?:;name="([^"]*)")?$/

/** The value of one component, written as in `signature-input`: `"@path"`, `"content-type"`. */
export function componentValue(message: HttpSignatureMessage, component: string): string {
  const m = COMPONENT.exec(component)
  if (!m)
    throw new HttpSignatureError(`The component ${component} uses a parameter Tars does not support (sf, key, bs, req, tr).`)

  const [, name, parameter] = m as unknown as [string, string, string | undefined]
  if (parameter !== undefined && name !== '@query-param') throw new HttpSignatureError('Only @query-param takes a name parameter.')

  switch (name) {
    case '@method':
      return message.method ?? missing(name)
    case '@target-uri':
      return target(message).uri
    case '@authority':
      return target(message).authority
    case '@scheme':
      return target(message).scheme
    case '@request-target':
      return target(message).requestTarget
    case '@path':
      return target(message).path
    case '@query':
      return target(message).query
    case '@query-param':
      return queryParam(target(message).query, parameter ?? missing('@query-param name'))
    case '@status':
      return message.status?.toString() ?? missing(name)
  }

  if (name.startsWith('@')) throw new HttpSignatureError(`Unknown derived component ${name}.`)

  const values = message.headers.filter(([k]) => k.toLowerCase() === name).map(([, v]) => v.replace(/^[ \t]+|[ \t]+$/g, ''))

  return values.length ? values.join(', ') : missing(name)
}

const missing = (what: string): never => {
  throw new HttpSignatureError(`The message has no ${what}.`)
}

function target(message: HttpSignatureMessage) {
  const uri = message.targetUri ?? missing('target URI')
  let parsed: URL

  try {
    parsed = new URL(uri)
  } catch {
    throw new HttpSignatureError(`The target URI ${uri} is not absolute.`)
  }

  // Path and query come from the URI as sent, not from URL, which normalizes their encoding.
  const afterAuthority = uri.slice(uri.indexOf('://') + 3).search(/[/?#]/)
  let rest = afterAuthority < 0 ? '' : uri.slice(uri.indexOf('://') + 3 + afterAuthority)
  if (rest.includes('#')) rest = rest.slice(0, rest.indexOf('#'))

  const q = rest.indexOf('?')
  const path = (q < 0 ? rest : rest.slice(0, q)) || '/'
  const query = q < 0 ? '?' : rest.slice(q)

  return {
    uri,
    scheme: parsed.protocol.slice(0, -1).toLowerCase(),
    authority: parsed.host.toLowerCase(),
    path,
    query,
    requestTarget: path + (q < 0 ? '' : query),
  }
}
