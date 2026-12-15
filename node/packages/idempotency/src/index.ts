import { createHash } from 'node:crypto'
import type { Cache } from '@leonardopottmayer/tars-caching'
import { TarsError, TarsErrorCodes } from '@leonardopottmayer/tars-core'
import { currentTenant } from '@leonardopottmayer/tars-multitenancy'
import { currentUser } from '@leonardopottmayer/tars-user-context'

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

/** What the cache holds: the request's fingerprint, and once it answered, the response (body as base64, as in .NET). */
interface IdempotencyRecord {
  fingerprint: string
  status?: number
  contentType?: string
  location?: string
  body?: string
}

export interface IdempotencyOptions {
  /** Where keys live: Redis when several instances serve the API. Needs `setIfAbsent`. */
  cache: Cache
  /** How long a kept response is replayed. Default 24 hours. */
  retentionMs?: number
  /** How long a claim holds the key while the first request runs; it expires on its own after. Default 1 minute. */
  claimTimeoutMs?: number
}

/** The request as an adapter sees it. */
export interface IdempotentRequest {
  method: string
  /** The path and query as received. */
  target: string
  body: Uint8Array | string
  /** The Idempotency-Key header, undefined when absent. */
  header: string | undefined
  /** Refuse a request without the header; otherwise it runs as usual. */
  required: boolean
}

/** What to do with a request: run it as usual, replay a kept response, or run it and report how it answered. */
export type IdempotencyDecision =
  | { action: 'run-without' }
  | { action: 'replay'; response: KeptResponse }
  | { action: 'run'; finish(response: KeptResponse | undefined): Promise<void> }

export interface Idempotency {
  /** Decides, claiming the key when the request runs. Throws the spec's TarsError for a refused request. Call `finish`
   * with how it answered, or with undefined when it threw: a kept status is stored, anything else releases the key. */
  begin(request: IdempotentRequest): Promise<IdempotencyDecision>
}

/** The engine every adapter uses. The caller is tars-user-context's user and tars-multitenancy's tenant. */
export function idempotency({ cache, retentionMs = 24 * 60 * 60_000, claimTimeoutMs = 60_000 }: IdempotencyOptions): Idempotency {
  if (!(retentionMs > 0) || !(claimTimeoutMs > 0)) throw new RangeError('idempotency: retentionMs and claimTimeoutMs must be positive.')
  const refuse = (type: 'validation' | 'conflict' | 'business', code: string, detail: string) => new TarsError(type, { code, detail })
  return {
    async begin({ method, target, body, header, required }) {
      if (header === undefined) {
        if (required) throw refuse('validation', TarsErrorCodes.IdempotencyKeyMissing, 'This endpoint requires an Idempotency-Key header.')
        return { action: 'run-without' }
      }
      const key = parseKey(header)
      if (key === undefined)
        throw refuse('validation', TarsErrorCodes.IdempotencyKeyInvalid, `The Idempotency-Key must have 1 to ${MAX_KEY_LENGTH} characters.`)

      const stored = storageKey(currentTenant()?.key, currentUser()?.id, key)
      const print = fingerprint(method, target, body)
      // A claim that expires between the two calls is taken again, once.
      for (let attempt = 0; ; attempt++) {
        if (await cache.setIfAbsent<IdempotencyRecord>(stored, { fingerprint: print }, { ttlMs: claimTimeoutMs })) break
        const record = await cache.get<IdempotencyRecord>(stored)
        if (!record) {
          if (attempt === 0) continue
          throw refuse('conflict', TarsErrorCodes.IdempotencyInProgress, 'A request with this Idempotency-Key is still running.')
        }
        if (record.fingerprint !== print)
          throw refuse('business', TarsErrorCodes.IdempotencyKeyReused, 'This Idempotency-Key was used for another request.')
        if (record.status == null)
          throw refuse('conflict', TarsErrorCodes.IdempotencyInProgress, 'A request with this Idempotency-Key is still running.')
        const response: KeptResponse = { status: record.status, body: Buffer.from(record.body ?? '', 'base64') }
        if (record.contentType) response.contentType = record.contentType
        if (record.location) response.location = record.location
        return { action: 'replay', response }
      }

      return {
        action: 'run',
        async finish(response) {
          if (!response || !isKept(response.status)) return cache.delete(stored)
          const record: IdempotencyRecord = { fingerprint: print, status: response.status, body: Buffer.from(response.body).toString('base64') }
          if (response.contentType) record.contentType = response.contentType
          if (response.location) record.location = response.location
          await cache.set(stored, record, { ttlMs: retentionMs })
        },
      }
    },
  }
}
