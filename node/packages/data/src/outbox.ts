import type { OutgoingMessage, Transport } from '@leonardopottmayer/tars-messaging'
import type { UnitOfWork } from './unit-of-work.js'

/** A message the relay claimed for delivery. */
export interface LeasedMessage {
  /** The outbox row id. */
  readonly id: string
  /** Failed deliveries so far. */
  readonly attempts: number
  readonly message: OutgoingMessage
}

/** Where the outbox lives: a table or collection in the same database as the state the events describe. */
export interface OutboxStore {
  /** Writes `message` in the open transaction of the store's unit of work. */
  add(message: OutgoingMessage): Promise<void>
  /** Claims up to `batchSize` due messages, oldest first, hidden from other relays until `until`. Commits on its own. */
  lease(now: Date, until: Date, batchSize: number): Promise<LeasedMessage[]>
  dispatched(id: string, now: Date): Promise<void>
  /** Records a failed delivery: `nextAttemptAt` is the next try, or null when the message is dead. */
  failed(id: string, attempts: number, error: string, nextAttemptAt: Date | null): Promise<void>
  /** Deletes up to `batchSize` messages dispatched before `before`, and says how many. */
  purge(before: Date, batchSize: number): Promise<number>
}

export interface OutboxTransportOptions {
  /** The broker the relay delivers to. Consuming goes straight to it. */
  transport: Transport
  outbox: OutboxStore
  /** The unit of work of the outbox's database. A publish outside its `run` gets a transaction of its own. */
  unitOfWork: UnitOfWork
}

/**
 * A transport that writes to the outbox instead of the broker, in the transaction of the state change, so the event
 * is sent if and only if the change commits. Give it to `createBus`; `outboxRelay` delivers what it writes.
 */
export function outboxTransport({ transport, outbox, unitOfWork }: OutboxTransportOptions): Transport {
  return {
    keyedRouting: transport.keyedRouting,
    publish: (message) => unitOfWork.run(() => outbox.add(message)),
    start: (bindings, deliver) => transport.start(bindings, deliver),
    close: () => transport.close(),
  }
}

export interface OutboxRelayOptions {
  outbox: OutboxStore
  /** The broker. */
  transport: Transport
  /** How often the relay looks for due messages when the last pass found fewer than a batch. Default 5 s. */
  pollingIntervalMs?: number
  /** Messages claimed per pass. Default 100. */
  batchSize?: number
  /** Deliveries tried before a message is dead. Default 8. */
  maxAttempts?: number
  /** How long a claimed message stays hidden from other relays. Keep it above the slowest delivery. Default 5 min. */
  leaseMs?: number
  /** The wait after failed attempt `n`. Default 2^n seconds, at most 5 minutes. */
  backoffMs?: (attempt: number) => number
  /** How long dispatched messages are kept; 0 keeps them for good. Default 7 days. */
  retentionMs?: number
  /** How often dispatched messages are purged. Default 1 hour. */
  purgeIntervalMs?: number
  /** Messages deleted per purge pass. Default 500. */
  purgeBatchSize?: number
  /** Called when a delivery or a pass fails. */
  onError?: (error: unknown) => void
}

export interface OutboxRelay {
  /** One pass: claims a batch, delivers it and records the outcomes. Resolves to how many were dispatched. */
  drainOnce(): Promise<number>
  /** Deletes one batch of dispatched messages past retention. */
  purgeOnce(): Promise<number>
  /** Polls until `stop`. */
  start(): void
  /** Stops polling and waits for the pass in flight. */
  stop(): Promise<void>
}

/** Delivers the outbox to the broker. Any number of instances can run: each claims different messages. */
export function outboxRelay(options: OutboxRelayOptions): OutboxRelay {
  const {
    outbox,
    transport,
    pollingIntervalMs = 5_000,
    batchSize = 100,
    maxAttempts = 8,
    leaseMs = 300_000,
    backoffMs = (attempt) => Math.min(300, 2 ** attempt) * 1_000,
    retentionMs = 7 * 24 * 3_600_000,
    purgeIntervalMs = 3_600_000,
    purgeBatchSize = 500,
    onError,
  } = options
  let timer: NodeJS.Timeout | undefined
  let running: Promise<unknown> = Promise.resolve()
  let stopped = true
  let lastPurge = 0

  async function drainOnce() {
    const now = new Date()
    const leased = await outbox.lease(now, new Date(now.getTime() + leaseMs), batchSize)
    let dispatched = 0
    for (const { id, attempts, message } of leased) {
      try {
        await transport.publish(message)
        await outbox.dispatched(id, new Date())
        dispatched++
      } catch (error) {
        onError?.(error)
        const attempt = attempts + 1
        const next = attempt >= maxAttempts ? null : new Date(Date.now() + backoffMs(attempt))
        await outbox.failed(id, attempt, error instanceof Error ? error.message : String(error), next)
      }
    }
    return dispatched
  }

  const purgeOnce = () => (retentionMs > 0 ? outbox.purge(new Date(Date.now() - retentionMs), purgeBatchSize) : Promise.resolve(0))

  async function pass() {
    let full = false
    try {
      full = (await drainOnce()) >= batchSize
      if (Date.now() - lastPurge >= purgeIntervalMs) {
        lastPurge = Date.now()
        await purgeOnce()
      }
    } catch (error) {
      onError?.(error)
    }
    if (!stopped) timer = setTimeout(() => (running = pass()), full ? 0 : pollingIntervalMs)
  }

  return {
    drainOnce,
    purgeOnce,
    start() {
      if (!stopped) return
      stopped = false
      running = pass()
    },
    async stop() {
      stopped = true
      clearTimeout(timer)
      await running
    },
  }
}
