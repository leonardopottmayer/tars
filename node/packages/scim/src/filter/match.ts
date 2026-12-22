import { find, get, isExtension, split } from '../attributes.js'
import type { ScimFilter, ScimResourceKind } from '../models.js'
import { SCHEMAS, type ScimAttribute } from '../schemas.js'
import { resolve } from './check.js'

type Json = Record<string, unknown>

const container = (resource: Json, path: string) => (isExtension(split(path).schema) ? (get(resource, SCHEMAS.enterpriseUser) as Json | undefined) : resource)

/** Whether a resource's JSON matches: names and strings case-insensitive, except `id`, `externalId` and `meta`. */
export function matches(filter: ScimFilter, node: Json, kind: ScimResourceKind, parent?: ScimAttribute): boolean {
  switch (filter.op) {
    case 'and':
      return matches(filter.left, node, kind, parent) && matches(filter.right, node, kind, parent)
    case 'or':
      return matches(filter.left, node, kind, parent) || matches(filter.right, node, kind, parent)
    case 'not':
      return !matches(filter.filter, node, kind, parent)
    case 'valuePath': {
      const items = get(container(node, filter.path), split(filter.path).attribute)
      const attribute = resolve(filter.path, kind, undefined).attribute
      return Array.isArray(items) && items.some((i) => i && typeof i === 'object' && matches(filter.filter, i as Json, kind, attribute))
    }
    case 'pr':
      return leaves(node, filter.path, kind, parent).values.some((l) => l !== '')
    default: {
      const { values, caseExact, type } = leaves(node, filter.path, kind, parent)
      if (filter.value === null) return filter.op === 'eq' ? values.length === 0 : filter.op === 'ne' && values.length > 0
      if (filter.op === 'ne') return !values.some((l) => holds(l, 'eq', filter.value!, caseExact, type))
      return values.some((l) => holds(l, filter.op, filter.value!, caseExact, type))
    }
  }
}

function holds(leaf: unknown, op: string, value: string | number | boolean, caseExact: boolean, type: string) {
  let order: number
  if (typeof value === 'string' && typeof leaf === 'string') {
    const a = Date.parse(leaf)
    const b = Date.parse(value)

    if (type === 'dateTime' && !Number.isNaN(a) && !Number.isNaN(b)) order = a - b
    else {
      const [text, s] = caseExact ? [leaf, value] : [leaf.toLowerCase(), value.toLowerCase()]
      if (op === 'co') return text.includes(s)
      if (op === 'sw') return text.startsWith(s)
      if (op === 'ew') return text.endsWith(s)
      order = text < s ? -1 : text > s ? 1 : 0
    }
  } else if (typeof value === 'number' && typeof leaf === 'number') order = leaf - value
  else if (typeof value === 'boolean' && typeof leaf === 'boolean') return op === 'eq' && leaf === value
  else return false

  return { eq: order === 0, gt: order > 0, ge: order >= 0, lt: order < 0, le: order <= 0 }[op] ?? false
}

// The values a path reaches: a multi-valued complex attribute without a sub-attribute compares its "value"s.
function leaves(node: Json, path: string, kind: ScimResourceKind, parent: ScimAttribute | undefined) {
  const { attribute, sub } = resolve(path, kind, parent)
  const subName = parent ? undefined : split(path).sub
  const value = get(parent ? node : container(node, path), parent ? path : split(path).attribute)
  const target = sub ?? (attribute.multiValued && attribute.sub ? find(attribute.sub, 'value') : undefined) ?? attribute
  let values: unknown[]

  if (Array.isArray(value)) values = subName ? value.map((i) => get(i, subName)) : attribute.sub ? value.map((i) => get(i, 'value')) : value
  else values = [subName && value && typeof value === 'object' ? get(value, subName) : value]

  return { values: values.filter((v) => v !== undefined && v !== null), caseExact: !!target.caseExact || attribute.name === 'meta', type: target.type }
}
