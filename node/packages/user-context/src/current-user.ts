import { AsyncLocalStorage } from 'node:async_hooks'
import { unauthorized } from '@leonardopottmayer/tars-core'
import type { TarsUser } from './user.js'

// On globalThis, so copies of this package in different bundles (Next.js) share it.
const storage = ((globalThis as Record<symbol, unknown>)[Symbol.for('tars.user')] ??= new AsyncLocalStorage<TarsUser>()) as AsyncLocalStorage<TarsUser>

/** Runs `fn` with `user` as the current user. */
export const runWithUser = <T>(user: TarsUser | undefined, fn: () => T): T => (user ? storage.run(user, fn) : fn())

/** The user of the running request, or `undefined` when it is anonymous (or outside a request). */
export const currentUser = <C extends object = Record<string, unknown>>(): TarsUser<C> | undefined => storage.getStore() as TarsUser<C> | undefined

/** The user of the running request; throws a 401 `Tars.Unauthorized` when it is anonymous. */
export function requireUser<C extends object = Record<string, unknown>>(): TarsUser<C> {
  const user = currentUser<C>()
  if (!user) throw unauthorized()
  return user
}
