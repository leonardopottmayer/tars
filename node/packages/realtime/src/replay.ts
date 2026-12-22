import type { RealtimeEnvelope } from './wire.js'

/** The recent messages an instance keeps, so a client that reconnects with `Last-Event-ID` gets what it missed. */
export interface ReplayStore {
  add(envelope: RealtimeEnvelope): void
  /** The messages kept after `lastEventId`, oldest first; `found` is false when it wasn't kept. */
  after(lastEventId: string): { found: boolean; messages: RealtimeEnvelope[]; newestId?: string }
}

/** Keeps the last `capacity` messages (default 1000), none older than `windowMs` (default 5 minutes). */
export function memoryReplayStore(options: { capacity?: number; windowMs?: number; now?: () => number } = {}): ReplayStore {
  const { capacity = 1000, windowMs = 5 * 60_000, now = Date.now } = options
  const kept: { envelope: RealtimeEnvelope; at: number }[] = []
  const trim = () => {
    const oldest = now() - windowMs
    while (kept.length > 0 && (kept.length > capacity || kept[0]!.at < oldest)) kept.shift()
  }

  return {
    add(envelope) {
      kept.push({ envelope, at: now() })
      trim()
    },
    after(lastEventId) {
      trim()
      const newestId = kept.at(-1)?.envelope.message.id
      const index = kept.findLastIndex((k) => k.envelope.message.id === lastEventId)
      return index < 0 ? { found: false, messages: [], newestId } : { found: true, messages: kept.slice(index + 1).map((k) => k.envelope), newestId }
    },
  }
}
