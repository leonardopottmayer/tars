/** Reads the overrides an administrator stored. Writing them is the application's job; call `invalidate()` after. */
export interface FeatureFlagStore {
  overrides(): Promise<Record<string, boolean>>
}

/** Overrides in memory, for tests and for applications that switch flags only in code. */
export function memoryFeatureFlagStore(): FeatureFlagStore & { set(key: string, enabled: boolean | undefined): void } {
  const overrides = new Map<string, boolean>()
  return {
    overrides: async () => Object.fromEntries(overrides),
    set: (key, enabled) => void (enabled === undefined ? overrides.delete(key) : overrides.set(key, enabled)),
  }
}
