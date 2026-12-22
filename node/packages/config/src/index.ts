import { prettifyError, type z } from 'zod'

export interface LoadConfigOptions {
  /** Only variables starting with `<prefix>__` are read, and the prefix is dropped (`TARS` reads `TARS__CACHING__...`). */
  prefix?: string
  /** Where the variables come from. Defaults to `process.env`. */
  env?: Record<string, string | undefined>
}

/**
 * Reads environment variables into an object and validates it with `schema`, throwing at startup when a value is
 * missing or wrong. `__` separates sections and `SNAKE_CASE` becomes camelCase:
 * `CACHING__DEFAULT_TTL_SECONDS=60` gives `{ caching: { defaultTtlSeconds: '60' } }`. Values arrive as strings; use
 * `z.coerce` in the schema for numbers and booleans.
 */
export function loadConfig<S extends z.ZodType>(schema: S, options: LoadConfigOptions = {}): z.output<S> {
  const { prefix, env = process.env } = options
  const raw: Record<string, unknown> = {}

  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue

    let path = name.split('__')
    if (prefix) {
      if (path[0]?.toUpperCase() !== prefix.toUpperCase() || path.length < 2) continue
      path = path.slice(1)
    }

    set(raw, path.map(camelCase), value)
  }

  const result = schema.safeParse(raw)
  if (!result.success) throw new Error(`Invalid configuration${prefix ? ` (${prefix})` : ''}:\n${prettifyError(result.error)}`)

  return result.data
}

const camelCase = (segment: string): string =>
  /[a-z]/.test(segment) ? segment : segment.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())

function set(target: Record<string, unknown>, path: string[], value: string): void {
  let node = target
  for (const key of path.slice(0, -1)) {
    const next = node[key]
    node = typeof next === 'object' && next !== null ? (next as Record<string, unknown>) : (node[key] = {})
  }

  node[path.at(-1)!] = value
}
