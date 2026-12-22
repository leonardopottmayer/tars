import { PROBLEM_CONTENT_TYPE, problemFor, TarsError, unauthorized } from '@leonardopottmayer/tars-core'
import { contextFromHeaders, runWithContext, type TarsContext } from '@leonardopottmayer/tars-context'
import { resolveTenant, runWithTenant, type Tenant, type TenantResolution } from '@leonardopottmayer/tars-multitenancy'
import { type Authenticator, InvalidTokenError, invalidTokenAnswer, runWithUser, type TarsUser } from '@leonardopottmayer/tars-user-context'
import type { LocalConnection, RealtimeHub } from './hub.js'
import { type RealtimeConnection, type RealtimeMessage, SSE_HEARTBEAT, sseFrame, sseOpen, sseResetFrame } from './wire.js'

/** How an endpoint admits connections (spec/realtime.md, "Opening a connection"). */
export interface RealtimeEndpointOptions<R = unknown> {
  hub: RealtimeHub
  /** Who connects: tars-user-context's `bearer(...)`. Without it, every connection is anonymous. */
  authenticate?: Authenticator
  /** The tenant of the connection, as tars-multitenancy resolves a request's. */
  tenants?: TenantResolution
  /** Lets in connections without a user. Default false: `401 Tars.Unauthorized`. */
  allowAnonymous?: boolean
  /** Reads the token from the `access_token` query parameter too. Default false: query strings end up in logs. */
  queryToken?: boolean
  /**
   * Called once the connection is admitted, before it starts, with its user, tenant and correlation id as the current
   * ones: join it to groups here. A `TarsError` thrown here refuses the connection with its status.
   */
  onConnect?: (connection: RealtimeConnection, request: R) => void | Promise<void>
}

/** A request as the endpoints read it, whatever the server. */
export interface EndpointRequest {
  header(name: string): string | null | undefined
  readonly host: string | null | undefined
  /** Path and query. */
  readonly url: string
}

/** An HTTP answer to a refused connection. */
export interface Refusal {
  status: number
  headers: Record<string, string>
  body: string
}

export interface Admitted {
  user?: TarsUser
  tenant?: Tenant
  context: TarsContext
  connection: LocalConnection
  /** Runs `fn` with the connection's user, tenant and correlation id as the current ones. */
  within<T>(fn: () => T): T
}

const refusal = (error: unknown, path: string): Refusal => {
  if (error instanceof InvalidTokenError) return invalidTokenAnswer(path)
  if (!(error instanceof TarsError)) console.error('Opening a realtime connection failed', error)
  return { status: problemFor(error).status, headers: { 'content-type': PROBLEM_CONTENT_TYPE }, body: JSON.stringify(problemFor(error, { instance: path })) }
}

/**
 * Admits a connection: its user, tenant and `onConnect`. Messages for it that arrive before it starts go to `send` once
 * it does; until then `send` is not called.
 */
export async function admit<R>(options: RealtimeEndpointOptions<R>, request: EndpointRequest, raw: R, send: (m: RealtimeMessage) => void): Promise<Admitted | Refusal> {
  const url = new URL(request.url, 'http://localhost')
  const queried = options.queryToken ? url.searchParams.get('access_token') : null
  const header = (name: string) => {
    const value = request.header(name)
    return !value && queried && name.toLowerCase() === 'authorization' ? `Bearer ${queried}` : value
  }

  const context = contextFromHeaders(header)
  let connection: LocalConnection | undefined

  try {
    const user = await options.authenticate?.(header)
    if (!user && !options.allowAnonymous) throw unauthorized()

    const tenant = options.tenants ? await runWithUser(user, () => resolveTenant(options.tenants!, { header, host: request.host })) : undefined
    const within = <T>(fn: () => T): T => runWithContext(context, () => runWithUser(user, () => runWithTenant(tenant, fn)))

    connection = options.hub.connect({ tenant: tenant?.key, user: user?.id, send })
    const admitted: Admitted = { user, tenant, context, connection, within }

    await within(() => options.onConnect?.(connection!, raw))

    return admitted
  } catch (error) {
    connection?.close()
    return refusal(error, url.pathname)
  }
}

/** Calls `onExpiry` when the user's token expires (its `exp`); returns what cancels it. */
export function expiry(user: TarsUser | undefined, onExpiry: () => void): () => void {
  const exp = user?.claims.exp
  if (typeof exp !== 'number') return () => {}

  const delay = Math.max(0, exp * 1000 - Date.now())
  // ponytail: a token that lives longer than setTimeout's limit (~24 days) is never ended; tokens live minutes.
  if (delay > 2 ** 31 - 1) return () => {}

  const timer = setTimeout(onExpiry, delay)

  return () => clearTimeout(timer)
}

/** Where an event stream is written: `write` returns false when the client fell too far behind. */
export interface EventStreamOutput {
  write(text: string): boolean
  end(): void
}

/**
 * Opens an event stream (spec/realtime.md, "Server-Sent Events"): the retry delay, what a reconnect missed, then live
 * messages and heartbeats, until the token expires or the client falls behind. Returns what stops it.
 */
export async function openEventStream<R>(
  options: RealtimeEndpointOptions<R>,
  request: EndpointRequest,
  raw: R,
): Promise<Refusal | { start(out: EventStreamOutput): () => void }> {
  const { hub } = options
  const pending: RealtimeMessage[] = []
  let live: ((m: RealtimeMessage) => void) | undefined
  const admitted = await admit(options, request, raw, (m) => (live ? live(m) : pending.push(m)))
  if ('status' in admitted) return admitted

  return {
    start(out) {
      let stopped = false
      const stop = () => {
        if (stopped) return
        stopped = true
        clearTimeout(heartbeat)
        cancelExpiry()
        admitted.connection.close()
      }

      const end = () => {
        stop()
        out.end()
      }

      const write = (text: string) => {
        if (stopped) return
        heartbeat.refresh()
        if (!out.write(text)) end()
      }

      const heartbeat = setTimeout(() => write(SSE_HEARTBEAT), hub.options.heartbeatMs)
      const cancelExpiry = expiry(admitted.user, end)

      write(sseOpen(hub.options.retryMs))
      const replayed = new Set<string>()
      const lastEventId = request.header('last-event-id')

      if (lastEventId) {
        const { messages, reset } = hub.replay(admitted.connection, lastEventId)
        if (reset) write(sseResetFrame(reset.newestId, hub.options.now()))

        for (const m of messages) {
          replayed.add(m.id)
          write(sseFrame(m))
        }
      }

      for (const m of pending) if (!replayed.has(m.id)) write(sseFrame(m))
      live = (m) => write(sseFrame(m))

      return stop
    },
  }
}
