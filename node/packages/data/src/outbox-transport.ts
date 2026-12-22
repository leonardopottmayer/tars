import type { Transport } from '@leonardopottmayer/tars-messaging'
import type { OutboxStore } from './outbox-store.js'
import type { UnitOfWork } from './unit-of-work.js'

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
