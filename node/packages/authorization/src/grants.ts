/** What a subject was granted, as patterns (spec/permissions.md). */
export interface Grants {
  /** The patterns of every role the subject holds. */
  roles: readonly string[]
  /** Patterns allowed directly to the subject. */
  allow: readonly string[]
  /** Patterns denied directly to the subject; a deny wins over any allow. */
  deny: readonly string[]
}

/** Reads a subject's grants: the application implements it over its own roles and grants. */
export interface GrantsStore {
  grants(subjectId: string): Promise<Grants>
}
