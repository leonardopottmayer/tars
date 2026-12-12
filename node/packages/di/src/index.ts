/** How long an instance lives: one per app, one per request (scope), or a new one on every resolve. */
export type Lifetime = 'singleton' | 'scoped' | 'transient'

/** A typed key for a registration. `name` is the key in name-based containers (Awilix); `key` in NestJS. */
export interface Token<T> {
  readonly name: string
  readonly key: symbol
  /** Type marker only; never set. */
  readonly __type?: T
}

export const token = <T>(name: string): Token<T> => ({ name, key: Symbol.for(`tars:${name}`) })

type Tokens<A extends unknown[]> = { [K in keyof A]: Token<A[K]> }

/**
 * One registration, independent of the container: what it provides, the tokens its factory receives (in order) and
 * its lifetime. A family exports a function returning its descriptors; an adapter registers them in a container.
 */
export interface Descriptor<T = unknown, A extends unknown[] = any[]> {
  readonly token: Token<T>
  readonly lifetime: Lifetime
  readonly inject: Tokens<A>
  readonly factory: (...deps: A) => T
}

const descriptor =
  (lifetime: Lifetime) =>
  <T, A extends unknown[] = []>(token: Token<T>, factory: (...deps: A) => T, inject?: Tokens<A>): Descriptor<T, A> => ({
    token,
    lifetime,
    factory,
    inject: (inject ?? []) as Tokens<A>,
  })

export const singleton = descriptor('singleton')
export const scoped = descriptor('scoped')
export const transient = descriptor('transient')
