import { split } from '../attributes.js'
import { ScimError } from '../errors.js'
import { parseFilter } from './parse.js'
import { invalid } from './tokenize.js'

/** A PATCH path: an attribute (maybe schema-qualified), an optional value filter and an optional sub-attribute. */
export function parsePath(path: string) {
  const name = (n: string) => (/^[A-Za-z0-9_$-]+$/.test(n) ? n : (() => { throw invalid(`'${n}' is not an attribute name.`) })())
  try {
    const open = path.indexOf('[')
    if (open < 0) {
      const { schema, attribute, sub } = split(path)
      return { schema, attribute: name(attribute), filter: undefined, sub: sub === undefined ? undefined : name(sub) }
    }

    let close = -1
    for (let i = open + 1, quoted = false; i < path.length; i++) {
      if (path[i] === '\\' && quoted) i++
      else if (path[i] === '"') quoted = !quoted
      else if (path[i] === ']' && !quoted) {
        close = i
        break
      }
    }

    if (close < 0) throw invalid("The value filter has no ']'.")

    const head = split(path.slice(0, open))
    if (head.sub !== undefined) throw invalid('A value filter follows an attribute, not a sub-attribute.')

    const tail = path.slice(close + 1)
    if (tail && tail[0] !== '.') throw invalid('Only a sub-attribute may follow a value filter.')

    return { schema: head.schema, attribute: name(head.attribute), filter: parseFilter(path.slice(open + 1, close)), sub: tail ? name(tail.slice(1)) : undefined }
  } catch (e) {
    throw new ScimError(400, 'invalidPath', `The path '${path}' doesn't parse: ${(e as Error).message}`)
  }
}
