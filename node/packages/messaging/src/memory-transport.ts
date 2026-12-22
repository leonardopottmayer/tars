import { matchesTopic } from './events.js'
import type { Binding, OutgoingMessage, Transport } from './transport.js'

/**
 * A transport inside the process, for tests and for modules of one process: publishing delivers to the matching
 * subscriptions at once, and what fails for good lands in `deadLetters`.
 */
export function memoryTransport() {
  let bindings: readonly Binding[] = []
  let deliver: ((message: { contentType: string; body: string }) => Promise<void>) | undefined
  const deadLetters: OutgoingMessage[] = []

  return {
    keyedRouting: true,
    deadLetters,
    async publish(message: OutgoingMessage) {
      const wanted = bindings.some((b) => b.name === message.name && (!b.pattern || matchesTopic(b.pattern, message.routingKey)))
      if (!wanted || !deliver) return
      await deliver(message).catch(() => deadLetters.push(message))
    },
    async start(next: readonly Binding[], handler: typeof deliver) {
      bindings = next
      deliver = handler
    },
    async close() {
      deliver = undefined
    },
  } satisfies Transport & { deadLetters: OutgoingMessage[] }
}
