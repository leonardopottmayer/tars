import { find, get, isExtension, keyOf, under } from './attributes.js'
import { ScimError } from './errors.js'
import { checkFilter } from './filter/check.js'
import { matches } from './filter/match.js'
import { parsePath } from './filter/path.js'
import type { ScimFilter, ScimResourceKind } from './models.js'
import { SCHEMAS, type ScimAttribute } from './schemas.js'

type Json = Record<string, unknown>
const syntax = (detail: string) => new ScimError(400, 'invalidSyntax', detail)
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const valueOf = (node: unknown) => {
  const v = isObject(node) ? get(node, 'value') : node
  return typeof v === 'string' ? v : undefined
}

/**
 * Applies a PatchOp (RFC 7644, section 3.5.2) to a copy of a resource's JSON as spec/scim.md says: in order, all or
 * nothing, `op` case-insensitive. Attributes the service provider doesn't keep, and read-only ones, are skipped.
 */
export function applyPatch(resource: Json, request: unknown, kind: ScimResourceKind): Json {
  const operations = get(request, 'Operations')
  if (!Array.isArray(operations)) throw syntax('A PatchOp needs an Operations list.')

  const patched = structuredClone(resource)
  for (const operation of operations) {
    const op = get(operation, 'op')
    if (typeof op !== 'string') throw syntax('Every operation needs an op.')

    const name = op.toLowerCase()
    if (name !== 'add' && name !== 'replace' && name !== 'remove') throw syntax(`'${op}' is not add, replace or remove.`)

    const path = get(operation, 'path')
    apply(patched, name, typeof path === 'string' ? path : undefined, structuredClone(get(operation, 'value')), kind)
  }

  return patched
}

function apply(resource: Json, op: string, path: string | undefined, value: unknown, kind: ScimResourceKind) {
  if (path === undefined) {
    if (op === 'remove') throw new ScimError(400, 'noTarget', 'remove needs a path.')
    if (!isObject(value)) throw syntax('Without a path, the value is an object of attributes.')

    for (const [name, attribute] of Object.entries(value)) {
      // An extension as a whole ({"urn:…:enterprise:2.0:User": {...}}) is each of its attributes.
      if (isExtension(name) && isObject(attribute)) for (const [k, v] of Object.entries(attribute)) apply(resource, op, `${name}:${k}`, v, kind)
      else apply(resource, op, name, attribute, kind)
    }

    return
  }

  const target = parsePath(path)
  const definition = find(under(kind, target.schema), target.attribute)
  if (!definition || definition.readOnly) return

  if (target.filter) {
    try {
      checkFilter(target.filter, kind, definition)
    } catch (e) {
      throw new ScimError(400, 'invalidPath', (e as Error).message)
    }
  }

  const sub = target.sub === undefined ? undefined : find(definition.sub, target.sub)
  if (target.sub !== undefined && !sub) return
  if (op === 'remove' && definition.required && !target.filter && !target.sub) throw new ScimError(400, 'mutability', `${definition.name} is required.`)

  const extension = isExtension(target.schema)
  let container: Json | undefined = resource

  if (extension) {
    container = get(resource, SCHEMAS.enterpriseUser) as Json | undefined
    if (!container && op !== 'remove') resource[SCHEMAS.enterpriseUser] = container = {}
  }

  if (!container) return

  const key = keyOf(container, definition.name)

  if (target.filter) filtered(container, key, op, target.filter, sub?.name, value, kind, definition)
  else if (sub) subAttribute(container, key, op, sub.name, value)
  else whole(container, key, op, value, definition)

  if (extension && Object.keys(container).length === 0) delete resource[keyOf(resource, SCHEMAS.enterpriseUser)]
}

function whole(container: Json, key: string, op: string, value: unknown, attribute: ScimAttribute) {
  const existing = container[key]
  if (op === 'remove') {
    // With a value list, only the values with those "value"s go: how Entra and Okta remove group members.
    if (Array.isArray(value) && Array.isArray(existing)) {
      const removed = new Set(value.map(valueOf))
      container[key] = existing.filter((i) => !removed.has(valueOf(i)))
      if ((container[key] as unknown[]).length === 0) delete container[key]
    } else delete container[key]
    return
  }

  if (attribute.multiValued) {
    const values = Array.isArray(value) ? value : [value]
    if (op === 'replace' || !Array.isArray(existing)) container[key] = values
    else for (const v of values) if (v != null && !existing.some((i) => valueOf(i) !== undefined && valueOf(i) === valueOf(v))) existing.push(v)
    return
  }

  if (attribute.sub && isObject(existing) && isObject(value))
    for (const [name, change] of Object.entries(value)) existing[keyOf(existing, find(attribute.sub, name)?.name ?? name)] = change
  else container[key] = value
}

function subAttribute(container: Json, key: string, op: string, sub: string, value: unknown) {
  const existing = container[key]
  const targets = Array.isArray(existing)
    ? existing.filter(isObject)
    : isObject(existing) ? [existing] : op === 'remove' ? [] : [(container[key] = {}) as Json]

  for (const t of targets) {
    if (op === 'remove') delete t[keyOf(t, sub)]
    else t[keyOf(t, sub)] = structuredClone(value)
  }

  if (isObject(container[key]) && Object.keys(container[key] as Json).length === 0) delete container[key]
}

function filtered(container: Json, key: string, op: string, filter: ScimFilter, sub: string | undefined, value: unknown, kind: ScimResourceKind, attribute: ScimAttribute) {
  const items = Array.isArray(container[key]) ? (container[key] as unknown[]) : []
  const hits = items.filter((i): i is Json => isObject(i) && matches(filter, i, kind, attribute))

  if (hits.length === 0) {
    if (op === 'remove') return
    throw new ScimError(400, 'noTarget', 'The value filter matches no value.')
  }

  for (const hit of hits) {
    if (sub !== undefined) {
      if (op === 'remove') delete hit[keyOf(hit, sub)]
      else hit[keyOf(hit, sub)] = structuredClone(value)
    } else if (op === 'remove') items.splice(items.indexOf(hit), 1)
    else if (isObject(value)) {
      if (op === 'replace') for (const k of Object.keys(hit)) delete hit[k]
      for (const [name, change] of Object.entries(value)) hit[keyOf(hit, name)] = structuredClone(change)
    } else throw syntax('A value filter without a sub-attribute takes an object value.')
  }

  if (items.length === 0) delete container[key]
}
