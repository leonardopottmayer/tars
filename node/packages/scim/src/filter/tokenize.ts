import { ScimError } from '../errors.js'

export const invalid = (detail: string) => new ScimError(400, 'invalidFilter', detail)
export const COMPARISONS = new Set(['eq', 'ne', 'co', 'sw', 'ew', 'gt', 'ge', 'lt', 'le'])

export type Token = { text: string; quoted: boolean }

export function tokenize(filter: string): Token[] {
  const tokens: Token[] = []
  for (let i = 0; i < filter.length; ) {
    const c = filter[i]!
    if (/\s/.test(c)) {
      i++
    } else if ('()[]'.includes(c)) {
      tokens.push({ text: c, quoted: false })
      i++
    } else if (c === '"') {
      let end = i + 1
      while (end < filter.length && filter[end] !== '"') end += filter[end] === '\\' ? 2 : 1
      if (end >= filter.length) throw invalid('A string has no closing quote.')

      try {
        tokens.push({ text: JSON.parse(filter.slice(i, end + 1)) as string, quoted: true })
      } catch {
        throw invalid('A string is not a valid JSON string.')
      }

      i = end + 1
    } else {
      const start = i
      while (i < filter.length && !/[\s()[\]"]/.test(filter[i]!)) i++
      tokens.push({ text: filter.slice(start, i), quoted: false })
    }
  }

  return tokens
}
