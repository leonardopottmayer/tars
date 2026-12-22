import { createHash } from 'node:crypto'

// The parts of spec/headers.md, "Idempotency", that every implementation computes the same way.

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key'
export const REPLAYED_HEADER = 'Idempotent-Replayed'
export const MAX_KEY_LENGTH = 255

/** The key from the header value: spaces around it dropped, the quotes of a structured-field string optional. Undefined
 * for an empty key or one over 255 characters. */
export function parseKey(header: string): string | undefined {
  let key = header.trim()
  if (key.length >= 2 && key.startsWith('"') && key.endsWith('"')) key = key.slice(1, -1)
  return key.length === 0 || key.length > MAX_KEY_LENGTH ? undefined : key
}

/** Lowercase hex SHA-256 of `METHOD\ntarget\n` followed by the body bytes; the target is the path and query as received. */
export const fingerprint = (method: string, target: string, body: Uint8Array | string): string =>
  createHash('sha256').update(`${method}\n${target}\n`).update(body).digest('hex')

/** The cache key a key is kept under, scoped to the caller: `-` for a missing tenant or subject. */
export const storageKey = (tenant: string | undefined, subject: string | undefined, key: string): string =>
  `idempotency:${tenant || '-'}:${subject || '-'}:${key}`

/** Whether a response with this status is kept for replay; a 5xx or a 429 releases the key instead. */
export const isKept = (status: number): boolean => status < 500 && status !== 429

/** A response kept for replay. */
export interface KeptResponse {
  status: number
  contentType?: string
  location?: string
  body: Uint8Array
}
