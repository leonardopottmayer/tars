/** A flag as declared in code by the module that owns it. */
export interface FeatureFlagDefinition {
  /** Unique key, for example `finances.import`. */
  readonly key: string
  /** The state while no override is stored. Default on. */
  readonly defaultOn?: boolean
  /** Key of the parent flag: a flag is off whenever its parent is off. */
  readonly parent?: string
}

/** Every declared flag, checked when the catalog is built. */
export interface FeatureFlagCatalog {
  readonly definitions: readonly FeatureFlagDefinition[]
  find(key: string): FeatureFlagDefinition | undefined
}

/**
 * Builds the catalog from the flags each module declares, and refuses blank or duplicate keys, unknown parents and
 * parent cycles: a typo stops the application at startup.
 *
 * ```ts
 * featureFlagCatalog(financesFlags, notesFlags)
 * // financesFlags = [{ key: 'finances' }, { key: 'finances.import', parent: 'finances' }]
 * ```
 */
export function featureFlagCatalog(...modules: readonly (readonly FeatureFlagDefinition[])[]): FeatureFlagCatalog {
  const definitions = modules.flat()
  const byKey = new Map<string, FeatureFlagDefinition>()

  for (const d of definitions) {
    if (!d.key?.trim()) throw new TypeError('A feature flag has a blank key.')
    if (byKey.has(d.key)) throw new TypeError(`Feature flag '${d.key}' is declared twice.`)
    byKey.set(d.key, d)
  }

  for (const d of definitions) {
    const seen = new Set([d.key])
    for (let parent = d.parent; parent !== undefined; parent = byKey.get(parent)!.parent) {
      if (!byKey.has(parent)) throw new TypeError(`Feature flag '${d.key}' has an unknown parent '${parent}'.`)
      if (seen.has(parent)) throw new TypeError(`Feature flag '${d.key}' is in a parent cycle.`)
      seen.add(parent)
    }
  }

  return { definitions, find: (key) => byKey.get(key) }
}
