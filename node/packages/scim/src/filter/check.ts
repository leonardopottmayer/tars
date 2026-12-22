import { find, split, under } from '../attributes.js'
import type { ScimAttribute } from '../schemas.js'
import type { ScimFilter, ScimResourceKind } from '../models.js'
import { invalid } from './tokenize.js'

const unknown = (path: string) => invalid(`'${path}' is not an attribute of this resource.`)

export function resolve(path: string, kind: ScimResourceKind, parent: ScimAttribute | undefined) {
  if (parent) return { attribute: find(parent.sub, path) ?? (() => { throw unknown(path) })(), sub: undefined }
  const { schema, attribute: name, sub } = split(path)
  const attribute = find(under(kind, schema), name)
  if (!attribute) throw unknown(path)
  return { attribute, sub: sub === undefined ? undefined : (find(attribute.sub, sub) ?? (() => { throw unknown(path) })()) }
}

/** Throws a 400 `invalidFilter` when the filter names an attribute the resource doesn't have. */
export function checkFilter(filter: ScimFilter, kind: ScimResourceKind, parent?: ScimAttribute): void {
  switch (filter.op) {
    case 'and':
    case 'or':
      checkFilter(filter.left, kind, parent)
      return checkFilter(filter.right, kind, parent)
    case 'not':
      return checkFilter(filter.filter, kind, parent)
    case 'valuePath': {
      if (parent) throw unknown(filter.path)
      const { attribute, sub } = resolve(filter.path, kind, undefined)
      if (sub || !attribute.sub) throw invalid(`'${filter.path}' takes no value filter.`)
      return checkFilter(filter.filter, kind, attribute)
    }
    default:
      resolve(filter.path, kind, parent)
  }
}
