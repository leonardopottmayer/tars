import type { Cache } from '@leonardopottmayer/tars-caching'
import type { PermissionCatalog } from './catalog.js'
import type { GrantsStore } from './grants.js'

export interface AuthorizationOptions {
  catalog: PermissionCatalog
  store: GrantsStore
  /**
   * Where effective permissions are cached, per subject. Default: in this process. A shared cache (Redis, from
   * tars-caching) makes `invalidate` and `invalidateAll` reach every instance.
   */
  cache?: Cache
  /** How long a subject's permissions stay cached. Default 5 minutes. */
  ttlMs?: number
  /** Whether a feature flag is on; required when a permission declares a feature. */
  features?: (feature: string) => Promise<boolean>
}

export interface Authorization {
  /** Whether the subject holds the permission. Throws for a key that was never declared. */
  has(subjectId: string, permission: string): Promise<boolean>
  /** The subject's effective permissions: role patterns and allows, minus denies, expanded against the catalog. */
  effective(subjectId: string): Promise<ReadonlySet<string>>
  /**
   * Allows the current user (or `subjectId`) to go on, or throws: a 404 `Tars.FeatureDisabled` when a permission's
   * feature is off, a 403 `Tars.PermissionDenied` when there is no subject or it lacks a permission. Every permission
   * must be held.
   */
  authorize(permissions: string | readonly string[], subjectId?: string): Promise<void>
  /** Drops one subject's cached permissions: call it after their grants change. */
  invalidate(subjectId: string): Promise<void>
  /** Drops every subject's: call it after a role changes. */
  invalidateAll(): Promise<void>
}
