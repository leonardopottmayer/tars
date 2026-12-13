import { AsyncLocalStorage } from 'node:async_hooks'

/** What a use case depends on: everything inside `run` commits together, or nothing does. */
export interface UnitOfWork {
  /**
   * Runs `work` in a transaction, committed when it resolves and rolled back when it rejects. Inside another `run`
   * of the same unit of work, `work` joins that transaction.
   */
  run<T>(work: () => Promise<T>): Promise<T>
}

/** A unit of work over one database, with its open transaction for the adapters (repositories, the outbox). */
export interface TransactionalUnitOfWork<Tx> extends UnitOfWork {
  /** The transaction of the current `run`, or undefined outside one. */
  transaction(): Tx | undefined
}

/** Opens a transaction, hands it to `work`, commits when `work` resolves and rolls back when it rejects. */
export type Transactor<Tx> = <T>(work: (tx: Tx) => Promise<T>) => Promise<T>

// On globalThis, so two copies of this package in one process still share the open transactions.
const storage: AsyncLocalStorage<ReadonlyMap<object, unknown>> = ((globalThis as any)[Symbol.for('tars.data.transactions')] ??=
  new AsyncLocalStorage())

/**
 * A unit of work over any database or ORM: `transactor` is how that database opens a transaction, such as
 * `(work) => prisma.$transaction(work)`. The transaction lives on AsyncLocalStorage, so the code inside `run` needs
 * no parameter to reach it.
 */
export function unitOfWork<Tx>(transactor: Transactor<Tx>): TransactionalUnitOfWork<Tx> {
  const self: TransactionalUnitOfWork<Tx> = {
    run(work) {
      const open = storage.getStore()
      if (open?.has(self)) return work()
      return transactor((tx) => storage.run(new Map(open).set(self, tx), work))
    },
    transaction: () => storage.getStore()?.get(self) as Tx | undefined,
  }
  return self
}

/** The transaction of the current `run`; throws outside one, for writes that must be part of it. */
export function requireTransaction<Tx>(unitOfWork: TransactionalUnitOfWork<Tx>): Tx {
  const tx = unitOfWork.transaction()
  if (tx === undefined) throw new Error('No open transaction: call this inside unitOfWork.run().')
  return tx
}
