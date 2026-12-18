import { createHash, timingSafeEqual } from 'node:crypto'
import type { SignatureAlgorithmCatalog, SignatureKey, SignatureKeyResolver } from '@leonardopottmayer/tars-signatures'
import { isInnerList, readDictionary } from './structured-fields.js'

export { readDictionary, Token, type BareItem, type InnerList } from './structured-fields.js'

/**
 * The parts of an HTTP message a signature can cover: a request has a method and a target URI, a response has a
 * status; both have header fields, in the order they were sent. Names are compared without case.
 */
export interface HttpSignatureMessage {
  method?: string
  /** The request's full target URI, as sent (not normalized, so `@query` keeps its encoding). */
  targetUri?: string
  status?: number
  headers: [name: string, value: string][]
}

/**
 * One signature's input (RFC 9421, section 4.1): its label, the covered components in order, each written as it is in
 * `signature-input` (`"@method"`, `"@query-param";name="id"`, `"content-type"`), and the parameters in order.
 */
export interface HttpSignatureInput {
  label: string
  components: string[]
  parameters: [name: string, value: number | string][]
}

/** A signature made over a message: the header values to send and the signed base. */
export interface HttpMessageSignature {
  /** `label=(...);created=...` */
  signatureInput: string
  /** `label=:base64:` */
  signature: string
  signatureBase: string
}

/** A signature base can't be built: a component is missing, repeated or not supported. */
export class HttpSignatureError extends Error {
  override name = 'HttpSignatureError'
}

const param = (input: HttpSignatureInput, name: string) => input.parameters.find(([k]) => k === name)?.[1]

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

function queryParam(query: string, name: string): string {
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

const hash = (algorithm: string, body: Uint8Array) =>
  algorithm === 'sha-256' ? createHash('sha256').update(body).digest() : algorithm === 'sha-512' ? createHash('sha512').update(body).digest() : undefined

/** The `content-digest` field (RFC 9530) for `body`: `sha-256=:base64:`. `sha-256` and `sha-512`. */
export function computeContentDigest(algorithm: string, body: Uint8Array): string {
  const digest = hash(algorithm, body)
  if (!digest) throw new Error(`The digest algorithm '${algorithm}' is not supported.`)
  return `${algorithm}=:${digest.toString('base64')}:`
}

/** Whether a `content-digest` value names at least one supported algorithm and every supported one matches `body`. */
export function contentDigestMatches(fieldValue: string, body: Uint8Array): boolean {
  let members: Map<string, unknown>
  try {
    members = readDictionary(fieldValue)
  } catch {
    return false
  }
  let checkedAny = false
  for (const [algorithm, value] of members) {
    const expected = hash(algorithm, body)
    if (!expected) continue
    if (!(value instanceof Uint8Array) || value.length !== expected.length || !timingSafeEqual(expected, value)) return false
    checkedAny = true
  }
  return checkedAny
}

/** Signs an HTTP message as RFC 9421 says. */
export interface HttpMessageSigner {
  /** Throws when a covered component can't be read from the message, or `alg` is not the key's algorithm. */
  sign(message: HttpSignatureMessage, input: HttpSignatureInput, key: SignatureKey): HttpMessageSignature
}

/** A signer that signs with the algorithm of the key, found in the catalog. */
export function httpMessageSigner(algorithms: SignatureAlgorithmCatalog): HttpMessageSigner {
  return {
    sign(message, input, key) {
      const alg = param(input, 'alg')
      if (alg !== undefined && alg !== key.algorithm)
        throw new Error(`The alg parameter '${alg}' is not the algorithm of the key '${key.id}' (${key.algorithm}).`)
      const base = signatureBase(message, input)
      const signature = algorithms.get(key.algorithm).sign(Buffer.from(base, 'ascii'), key)
      return {
        signatureInput: `${input.label}=${serializeInput(input)}`,
        signature: `${input.label}=:${Buffer.from(signature).toString('base64')}:`,
        signatureBase: base,
      }
    },
  }
}

/** What a verifier requires of a signature. */
export interface HttpSignatureVerificationPolicy {
  /** The label of the signature to check. */
  label: string
  /** Components the signature must cover, written as in `signature-input`. */
  requiredComponents?: string[]
  /** How far `created` may be from now, before or after. Default 5 minutes. */
  toleranceMs?: number
  /** The algorithms accepted; undefined accepts every one in the catalog. */
  allowedAlgorithms?: string[]
  /** The keys trusted for this check; undefined uses the verifier's. */
  keys?: SignatureKeyResolver
}

/** `valid`; `invalid`: missing, malformed, unknown, not allowed or not verifying; `out-of-time`: outside the window. */
export type HttpSignatureOutcome = 'valid' | 'invalid' | 'out-of-time'

export interface HttpSignatureVerification {
  outcome: HttpSignatureOutcome
  reason?: string
  /** The key that verified it. */
  key?: SignatureKey
}

/** Verifies an RFC 9421 signature carried by an HTTP message. */
export interface HttpMessageVerifier {
  /**
   * Checks the signature labelled `policy.label` against the policy, and the body against `content-digest` when that
   * field is covered.
   */
  verify(message: HttpSignatureMessage, body: Uint8Array, policy: HttpSignatureVerificationPolicy): Promise<HttpSignatureVerification>
}

export interface HttpMessageVerifierDeps {
  algorithms: SignatureAlgorithmCatalog
  /** The keys the application trusts, unless a policy brings its own. */
  keys?: SignatureKeyResolver
  /** The clock, in milliseconds. Default `Date.now`. */
  now?: () => number
}

const field = (message: HttpSignatureMessage, name: string) => {
  const values = message.headers.filter(([k]) => k.toLowerCase() === name).map(([, v]) => v)
  return values.length ? values.join(', ') : undefined
}

/**
 * A verifier that checks in the order spec/webhooks.md gives: the label, the key, the covered components, the time
 * window, the content digest, then the signature. The first failing step decides the outcome.
 */
export function httpMessageVerifier({ algorithms, keys, now = Date.now }: HttpMessageVerifierDeps): HttpMessageVerifier {
  const invalid = (reason: string): HttpSignatureVerification => ({ outcome: 'invalid', reason })
  return {
    async verify(message, body, policy) {
      const inputField = field(message, 'signature-input')
      const signatureField = field(message, 'signature')
      if (inputField === undefined || signatureField === undefined)
        return invalid('The signature-input or signature field is missing.')
      let list: unknown, signature: unknown
      try {
        list = readDictionary(inputField).get(policy.label)
        signature = readDictionary(signatureField).get(policy.label)
      } catch (e) {
        return invalid(`A signature field is malformed: ${(e as Error).message}`)
      }
      if (!isInnerList(list) || !(signature instanceof Uint8Array))
        return invalid(`The label '${policy.label}' is not in both signature-input and signature.`)
      const parameters = list.parameters.filter((p): p is [string, number | string] => typeof p[1] === 'number' || typeof p[1] === 'string')
      const input: HttpSignatureInput = { label: policy.label, components: list.items, parameters }

      const keyId = param(input, 'keyid')
      const trusted = policy.keys ?? keys
      if (!trusted) throw new Error('No keys to verify with: give the verifier keys, or the policy its own.')
      const key = typeof keyId === 'string' ? await trusted.find(keyId) : undefined
      if (!key) return invalid('The key is missing or not trusted.')
      const alg = param(input, 'alg')
      if (alg !== undefined && alg !== key.algorithm) return invalid(`The alg parameter '${alg}' is not the key's algorithm.`)
      if (policy.allowedAlgorithms && !policy.allowedAlgorithms.includes(key.algorithm))
        return invalid(`The algorithm '${key.algorithm}' is not allowed.`)
      const algorithm = algorithms.find(key.algorithm)
      if (!algorithm) return invalid(`The algorithm '${key.algorithm}' is not registered.`)

      const uncovered = policy.requiredComponents?.find((c) => !input.components.includes(c))
      if (uncovered) return invalid(`The component ${uncovered} is required but not covered.`)

      const created = param(input, 'created')
      if (typeof created !== 'number') return invalid('The created parameter is missing.')
      const seconds = Math.floor(now() / 1000)
      if (Math.abs(seconds - created) > Math.floor((policy.toleranceMs ?? 300_000) / 1000))
        return { outcome: 'out-of-time', reason: 'created is outside the tolerance.' }
      const expires = param(input, 'expires')
      if (typeof expires === 'number' && seconds >= expires) return { outcome: 'out-of-time', reason: 'The signature expired.' }

      if (input.components.includes('"content-digest"')) {
        const digest = field(message, 'content-digest')
        if (digest === undefined || !contentDigestMatches(digest, body)) return invalid('The content digest does not match the body.')
      }

      let base: string
      try {
        base = signatureBase(message, input)
      } catch (e) {
        return invalid((e as Error).message)
      }
      return algorithm.verify(Buffer.from(base, 'ascii'), signature, key)
        ? { outcome: 'valid', key }
        : invalid('The signature does not verify.')
    },
  }
}
