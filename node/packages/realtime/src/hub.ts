import { randomUUID } from 'node:crypto'
import { problemFor, TarsError } from '@leonardopottmayer/tars-core'
import { type Backplane, memoryBackplane } from './backplane.js'
import { memoryReplayStore, type ReplayStore } from './replay.js'
import {
  ackFrame,
  errorFrame,
  isReserved,
  isValidType,
  matches,
  parseRequest,
  type RealtimeConnection,
  type RealtimeEnvelope,
  RealtimeErrorCodes,
  type RealtimeHandler,
  type RealtimeMessage,
  type RealtimeTarget,
  timestampOf,
} from './wire.js'

export interface RealtimeHubOptions {
  /** Default `memoryBackplane()`: one instance. */
  backplane?: Backplane
  /** Default `memoryReplayStore()`. */
  replay?: ReplayStore
  /** The WebSocket requests the application handles, by type. */
  handlers?: Record<string, RealtimeHandler>
  /** A heartbeat after this long without a frame. Default 15 000. */
  heartbeatMs?: number
  /** The reconnection delay an event stream tells the client. Default 3000. */
  retryMs?: number
  /** The largest WebSocket message a client may send. Default 64 KiB. */
  maxMessageBytes?: number
  /** A connection with more than this waiting to be written is closed (`1013`), and reconnects. Default 1 MiB. */
  maxBufferedBytes?: number
  now?: () => Date
}

/** A connection this instance holds: what the transports open, and the hub writes to. */
export interface LocalConnection extends RealtimeConnection {
  /** Removes it from the hub. */
  close(): void
}

export interface RealtimeHub {
  readonly options: Required<Omit<RealtimeHubOptions, 'backplane' | 'replay' | 'handlers'>>
  /** Publishes a message to the connections `target` reaches, on every instance. */
  publish(target: RealtimeTarget, type: string, data: unknown, options?: { version?: number; id?: string; timestamp?: Date | string }): Promise<RealtimeMessage>
  /** Called for every message the backplane delivers: kept for reconnects and written to the connections it reaches. */
  deliver(envelope: RealtimeEnvelope): void
  /** Opens a connection: from now on `send` gets every message it matches. */
  connect(init: { tenant?: string; user?: string; send: (message: RealtimeMessage) => void }): LocalConnection
  /** What a connection that reconnects with `lastEventId` is sent first: the messages it missed, or a reset. */
  replay(connection: RealtimeConnection, lastEventId: string): { messages: RealtimeMessage[]; reset?: { newestId?: string } }
  /** Handles a client's text frame: the reply frame to send, if any. */
  handle(text: string, connection: RealtimeConnection): Promise<string | undefined>
}

/**
 * The connections of this instance and the publisher: a message goes out through the backplane, and every message the
 * backplane delivers (this instance's own included) is kept for reconnects and written to the connections it reaches.
 */
export function realtimeHub(options: RealtimeHubOptions = {}): RealtimeHub {
  const { backplane = memoryBackplane(), replay = memoryReplayStore(), handlers = {} } = options
  for (const type of Object.keys(handlers))
    if (!isValidType(type) || isReserved(type))
      throw new Error(`'${type}' can't be handled: a message name is lowercase segments joined by dots, like 'chat.send-message', and the 'tars' area is reserved.`)

  const settings = {
    heartbeatMs: options.heartbeatMs ?? 15_000,
    retryMs: options.retryMs ?? 3000,
    maxMessageBytes: options.maxMessageBytes ?? 64 * 1024,
    maxBufferedBytes: options.maxBufferedBytes ?? 1024 * 1024,
    now: options.now ?? (() => new Date()),
  }

  const connections = new Map<string, LocalConnection & { send: (m: RealtimeMessage) => void }>()

  const hub: RealtimeHub = {
    options: settings,
    async publish(target, type, data, { version = 1, id = randomUUID(), timestamp = settings.now() } = {}) {
      if (!isValidType(type)) throw new Error(`'${type}' is not a message name (spec/events.md): lowercase segments joined by dots, like 'orders.order-paid'.`)
      if (!Number.isInteger(version) || version < 1) throw new Error('A message version is an integer from 1.')

      await subscribed
      const message: RealtimeMessage = { id, type, version, timestamp: typeof timestamp === 'string' ? timestamp : timestampOf(timestamp), data: data ?? null }
      await backplane.publish({ target, message })

      return message
    },
    deliver(envelope) {
      replay.add(envelope)
      for (const connection of connections.values()) if (matches(envelope.target, connection)) connection.send(envelope.message)
    },
    connect({ tenant, user, send }) {
      const groups = new Set<string>()
      const connection = {
        id: randomUUID(),
        ...(tenant !== undefined ? { tenant } : {}),
        ...(user !== undefined ? { user } : {}),
        isInGroup: (group: string) => groups.has(group),
        join: (group: string) => {
          if (!group) throw new Error('A group name is a non-empty string.')
          groups.add(group)
        },
        leave: (group: string) => void groups.delete(group),
        close: () => void connections.delete(connection.id),
        send,
      }

      connections.set(connection.id, connection)

      return connection
    },
    replay(connection, lastEventId) {
      const kept = replay.after(lastEventId)
      if (!kept.found) return { messages: [], reset: { newestId: kept.newestId } }
      return { messages: kept.messages.filter((e) => matches(e.target, connection)).map((e) => e.message) }
    },
    async handle(text, connection) {
      const request = parseRequest(text)
      if (request instanceof TarsError) return errorFrame(undefined, problemFor(request))

      const handler = isReserved(request.type) ? undefined : handlers[request.type]
      if (!handler)
        return errorFrame(request.id, problemFor(new TarsError('not-found', { code: RealtimeErrorCodes.UnknownMessage, detail: 'The message type is not handled.' })))

      try {
        const result = await handler(request, connection)
        return request.id !== undefined ? ackFrame(request.id, result) : undefined
      } catch (error) {
        if (!(error instanceof TarsError)) console.error(`The realtime handler of ${request.type} failed`, error)
        return errorFrame(request.id, problemFor(error))
      }
    },
  }

  const subscribed = backplane.subscribe(hub.deliver)

  return hub
}
