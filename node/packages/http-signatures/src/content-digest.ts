import { createHash, timingSafeEqual } from 'node:crypto'
import { readDictionary } from './structured-fields.js'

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
