import { randomUUID } from 'node:crypto'
import { type HttpProblem, TarsError } from '@leonardopottmayer/tars-core'

/** What a server pushes over Server-Sent Events and WebSocket (spec/realtime.md). */
export interface RealtimeMessage {
  /** Unique per message; the event id when the message comes from an integration event. */
  readonly id: string
  /** The message name, as spec/events.md names an event: `orders.order-paid`. */
  readonly type: string
  readonly version: number
  /** When the fact happened, RFC 3339 in UTC. */
  readonly timestamp: string
  readonly data: unknown
}

/** Who receives a message: a connection matches when it matches every field that is set; `{}` reaches every connection. */
export interface RealtimeTarget {
  readonly tenant?: string
  readonly user?: string
  readonly group?: string
  readonly connection?: string
}

/** A published message and its target, as instances exchange it through the backplane. */
export interface RealtimeEnvelope {
  readonly target: RealtimeTarget
  readonly message: RealtimeMessage
}

/** A client connected to this instance. */
export interface RealtimeConnection {
  readonly id: string
  readonly tenant?: string
  readonly user?: string
  isInGroup(group: string): boolean
  join(group: string): void
  leave(group: string): void
}

/** A request a WebSocket client sent: `{ type, id?, data? }`. */
export interface RealtimeRequest {
  readonly type: string
  readonly id?: string
  readonly data?: unknown
}

/**
 * Handles one message type a WebSocket client sends, with the connection's user, tenant and correlation id as the current
 * ones. What it returns is the `data` of the `tars.ack`; what it throws (a `TarsError`) becomes a `tars.error`.
 */
export type RealtimeHandler = (request: RealtimeRequest, connection: RealtimeConnection) => unknown

export const SUBPROTOCOL = 'tars.v1'
export const RESET_TYPE = 'tars.reset'
export const SSE_HEARTBEAT = ': ping\n\n'

export const RealtimeErrorCodes = {
  InvalidMessage: 'Tars.Realtime.InvalidMessage',
  UnknownMessage: 'Tars.Realtime.UnknownMessage',
} as const

const TYPE = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$/

/** Whether `type` is a message name: spec/events.md's event name. */
export const isValidType = (type: unknown): type is string => typeof type === 'string' && TYPE.test(type)

/** Whether `type` is in the `tars` area, reserved for this contract. */
export const isReserved = (type: string): boolean => type.startsWith('tars.')

/** Whether `connection` matches every field `target` sets. */
export const matches = (target: RealtimeTarget, connection: RealtimeConnection): boolean =>
  (target.tenant === undefined || target.tenant === connection.tenant) &&
  (target.user === undefined || target.user === connection.user) &&
  (target.group === undefined || connection.isInGroup(target.group)) &&
  (target.connection === undefined || target.connection === connection.id)

/** An RFC 3339 UTC instant, without a zero fraction: `2026-12-17T13:05:00Z`. */
export const timestampOf = (date: Date): string => date.toISOString().replace('.000Z', 'Z')

/** The message as compact JSON, fields in contract order. */
export const toJson = (m: RealtimeMessage): string =>
  JSON.stringify({ id: m.id, type: m.type, version: m.version, timestamp: m.timestamp, data: m.data ?? null })

/** The Server-Sent Events frame of a message. */
export const sseFrame = (m: RealtimeMessage): string => `id: ${m.id}\nevent: ${m.type}\ndata: ${toJson(m)}\n\n`

/** The first frame of an event stream. */
export const sseOpen = (retryMs: number): string => `retry: ${retryMs}\n\n`

/** The `tars.reset` message: its id is the newest kept one (the next reconnect resumes there), or a new one. */
export const resetMessage = (newestId: string | undefined, now: Date): RealtimeMessage => ({
  id: newestId ?? randomUUID(),
  type: RESET_TYPE,
  version: 1,
  timestamp: timestampOf(now),
  data: null,
})

/** The SSE frame of a `tars.reset`: its `id:` line is empty when the instance kept nothing. */
export const sseResetFrame = (newestId: string | undefined, now: Date): string =>
  `id: ${newestId ?? ''}\nevent: ${RESET_TYPE}\ndata: ${toJson(resetMessage(newestId, now))}\n\n`

/** The backplane message: `{ target, message }`, absent target fields not written. */
export const toBackplane = ({ target, message }: RealtimeEnvelope): string =>
  `{"target":${JSON.stringify({ tenant: target.tenant, user: target.user, group: target.group, connection: target.connection })},"message":${toJson(message)}}`

export function fromBackplane(text: string): RealtimeEnvelope {
  const { target, message } = JSON.parse(text) as RealtimeEnvelope
  const t: { -readonly [K in keyof RealtimeTarget]: RealtimeTarget[K] } = {}
  for (const key of ['tenant', 'user', 'group', 'connection'] as const) if (typeof target[key] === 'string') t[key] = target[key]
  return { target: t, message: { id: message.id, type: message.type, version: message.version, timestamp: message.timestamp, data: message.data ?? null } }
}

/** Reads a client's text frame: the request, or a `TarsError` with `Tars.Realtime.InvalidMessage`. */
export function parseRequest(text: string): RealtimeRequest | TarsError {
  const invalid = new TarsError('validation', { code: RealtimeErrorCodes.InvalidMessage, detail: 'The message is not a valid realtime request.' })
  let value: unknown

  try {
    value = JSON.parse(text)
  } catch {
    return invalid
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid

  const { type, id, data } = value as Record<string, unknown>
  if (!isValidType(type) || (id !== undefined && typeof id !== 'string')) return invalid

  return { type, ...(id !== undefined ? { id } : {}), ...('data' in value ? { data } : {}) }
}

/** The `tars.ack` reply. */
export const ackFrame = (replyTo: string, data: unknown): string => JSON.stringify({ type: 'tars.ack', replyTo, data: data ?? null })

/** The `tars.error` reply: the Problem Details body, without `instance`. */
export function errorFrame(replyTo: string | undefined, problem: HttpProblem): string {
  const { instance: _, ...error } = problem
  return JSON.stringify({ type: 'tars.error', ...(replyTo !== undefined ? { replyTo } : {}), error })
}
