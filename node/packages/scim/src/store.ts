import type { ScimFilter, ScimPage } from './models.js'

/**
 * Where the application keeps what a directory provisions. `list` answers a filter already parsed and checked:
 * `matches` evaluates one in memory, and a database store translates at least what directories send
 * (`userName eq`, `externalId eq`, `members[value eq]`).
 */
export interface ScimStore<T> {
  find(id: string): Promise<T | undefined>
  /** The resources matching `filter` (none: all), `count` of them from the 1-based `startIndex`. */
  list(filter: ScimFilter | undefined, startIndex: number, count: number): Promise<ScimPage<T>>
  /**
   * Stores a new resource. `userName` (users) and `displayName` (groups) are unique case-insensitively: the store keeps a
   * unique index and throws `ScimError(409, 'uniqueness')` when it is taken. The service checks first only for a clear
   * error; two racing writes both pass that check.
   */
  create(resource: T): Promise<void>
  /**
   * Stores the new state, its `userName` or `displayName` unique as for `create`. For a user whose `active` turns false,
   * the application ends their sessions and refresh tokens.
   */
  replace(resource: T): Promise<void>
  /** Deletes (or, for a user, only deactivates: the application decides). */
  delete(id: string): Promise<void>
}
