/** The standard action segments. */
export const PermissionActions = { Read: 'read', Create: 'create', Update: 'update', Delete: 'delete' } as const

/** Whether a key is valid: exactly three segments, `module.resource.action`, none blank or with `*`. */
export const isValidKey = (key: string): boolean => {
  const segments = key.split('.')
  return segments.length === 3 && segments.every((s) => s.trim() !== '' && !s.includes('*'))
}

/** Whether a grant pattern covers a key: `*`, a prefix ending in `.*`, or the exact key. Case-sensitive. */
export const matches = (pattern: string, key: string): boolean =>
  pattern === '*' || (pattern.endsWith('.*') ? key.startsWith(pattern.slice(0, -1)) : pattern === key)

/** Whether a key is granted: some allow covers it and no deny does. A deny wins over any allow, `*` included. */
export const isGranted = (key: string, allowed: readonly string[], denied: readonly string[]): boolean =>
  allowed.some((p) => matches(p, key)) && !denied.some((p) => matches(p, key))
