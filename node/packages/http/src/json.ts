/**
 * The JSON replacer for the spec's conventions: a `bigint` (an int64 beyond 2^53) is written as a string, which
 * `JSON.stringify` would otherwise refuse. Dates already serialize as RFC 3339 in UTC.
 */
export const tarsJsonReplacer = (_key: string, value: unknown): unknown => (typeof value === 'bigint' ? value.toString() : value)

/** `JSON.stringify` with `tarsJsonReplacer`. */
export const stringify = (value: unknown): string => JSON.stringify(value, tarsJsonReplacer)
