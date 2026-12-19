/** A SCIM error (RFC 7644, section 3.12): answered as the SCIM error body, not Problem Details. */
export class ScimError extends Error {
  override name = 'ScimError'
  /** `scimType`; none on a 404. */
  constructor(
    readonly status: number,
    readonly scimType: string | undefined,
    detail: string,
  ) {
    super(detail)
  }
}

export const SCHEMAS = {
  user: 'urn:ietf:params:scim:schemas:core:2.0:User',
  group: 'urn:ietf:params:scim:schemas:core:2.0:Group',
  enterpriseUser: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
  listResponse: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
  patchOp: 'urn:ietf:params:scim:api:messages:2.0:PatchOp',
  error: 'urn:ietf:params:scim:api:messages:2.0:Error',
} as const

/** A parsed filter (RFC 7644, section 3.4.2.2): the tree spec/scim.md fixes. `path` keeps its spelling. */
export type ScimFilter =
  | { op: 'eq' | 'ne' | 'co' | 'sw' | 'ew' | 'gt' | 'ge' | 'lt' | 'le'; path: string; value: string | number | boolean | null }
  | { op: 'pr'; path: string }
  | { op: 'and' | 'or'; left: ScimFilter; right: ScimFilter }
  | { op: 'not'; filter: ScimFilter }
  | { op: 'valuePath'; path: string; filter: ScimFilter }

export type ScimResourceKind = 'user' | 'group'
type Json = Record<string, unknown>

export interface ScimAttribute {
  name: string
  type: string
  multiValued?: boolean
  required?: boolean
  readOnly?: boolean
  caseExact?: boolean
  sub?: ScimAttribute[]
}

const meta: ScimAttribute = {
  name: 'meta', type: 'complex', readOnly: true, caseExact: true,
  sub: [
    { name: 'resourceType', type: 'string', readOnly: true, caseExact: true },
    { name: 'created', type: 'dateTime', readOnly: true },
    { name: 'lastModified', type: 'dateTime', readOnly: true },
    { name: 'location', type: 'reference', readOnly: true, caseExact: true },
  ],
}
const id: ScimAttribute = { name: 'id', type: 'string', readOnly: true, caseExact: true }
const externalId: ScimAttribute = { name: 'externalId', type: 'string', caseExact: true }

/** The attributes the service provider keeps (spec/scim.md), as RFC 7643 describes them. */
export const ATTRIBUTES: Record<'user' | 'enterpriseUser' | 'group', ScimAttribute[]> = {
  user: [
    id, externalId,
    { name: 'userName', type: 'string', required: true },
    { name: 'name', type: 'complex', sub: [{ name: 'givenName', type: 'string' }, { name: 'familyName', type: 'string' }, { name: 'formatted', type: 'string' }] },
    { name: 'displayName', type: 'string' },
    { name: 'emails', type: 'complex', multiValued: true, sub: [{ name: 'value', type: 'string' }, { name: 'type', type: 'string' }, { name: 'primary', type: 'boolean' }] },
    { name: 'active', type: 'boolean' },
    { name: 'groups', type: 'complex', multiValued: true, readOnly: true, sub: [{ name: 'value', type: 'string', readOnly: true, caseExact: true }, { name: 'display', type: 'string', readOnly: true }] },
    meta,
  ],
  enterpriseUser: [
    { name: 'employeeNumber', type: 'string' },
    { name: 'department', type: 'string' },
    { name: 'manager', type: 'complex', sub: [{ name: 'value', type: 'string', caseExact: true }] },
  ],
  group: [
    id, externalId,
    { name: 'displayName', type: 'string', required: true },
    { name: 'members', type: 'complex', multiValued: true, sub: [{ name: 'value', type: 'string', caseExact: true }, { name: 'display', type: 'string' }] },
    meta,
  ],
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
export const find = (attributes: ScimAttribute[] | undefined, name: string) => attributes?.find((a) => same(a.name, name))
/** A member of a JSON object, its name compared case-insensitively. */
export const get = (node: unknown, name: string): unknown =>
  node && typeof node === 'object' && !Array.isArray(node) ? Object.entries(node).find(([k]) => same(k, name))?.[1] : undefined
/** The key as the object spells it, or `name` when it isn't there. */
export const keyOf = (json: Json, name: string) => Object.keys(json).find((k) => same(k, name)) ?? name

/** `urn:…:User:name.familyName` → schema `urn:…:User`, attribute `name`, sub-attribute `familyName`. */
export function split(path: string) {
  let schema: string | undefined
  let rest = path
  if (/^urn:/i.test(path)) {
    const colon = path.lastIndexOf(':')
    schema = path.slice(0, colon)
    rest = path.slice(colon + 1)
  }
  const dot = rest.indexOf('.')
  return dot < 0 ? { schema, attribute: rest, sub: undefined } : { schema, attribute: rest.slice(0, dot), sub: rest.slice(dot + 1) }
}

export const isExtension = (schema: string | undefined) => !!schema && same(schema, SCHEMAS.enterpriseUser)

/** The attributes under `schema` (none: the core schema), or `undefined` for a schema the resource doesn't have. */
export function under(kind: ScimResourceKind, schema: string | undefined) {
  if (!schema || same(schema, SCHEMAS[kind])) return ATTRIBUTES[kind]
  return kind === 'user' && isExtension(schema) ? ATTRIBUTES.enterpriseUser : undefined
}

const invalid = (detail: string) => new ScimError(400, 'invalidFilter', detail)
const COMPARISONS = new Set(['eq', 'ne', 'co', 'sw', 'ew', 'gt', 'ge', 'lt', 'le'])

type Token = { text: string; quoted: boolean }

function tokenize(filter: string): Token[] {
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

/** The filter's tree; a 400 `invalidFilter` when it doesn't parse. */
export function parseFilter(filter: string): ScimFilter {
  const tokens = tokenize(filter)
  let at = 0
  const peek = () => (at < tokens.length ? tokens[at]!.text : 'end')
  const isWord = (word: string) => at < tokens.length && !tokens[at]!.quoted && same(tokens[at]!.text, word)
  const next = () => (at < tokens.length ? tokens[at++]! : (() => { throw invalid('The filter ends too early.') })())
  const expect = (text: string) => {
    if (!isWord(text)) throw invalid(`Expected '${text}', found '${peek()}'.`)
    at++
  }
  const or = (): ScimFilter => {
    let left = and()
    while (isWord('or')) {
      at++
      left = { op: 'or', left, right: and() }
    }
    return left
  }
  const and = (): ScimFilter => {
    let left = unary()
    while (isWord('and')) {
      at++
      left = { op: 'and', left, right: unary() }
    }
    return left
  }
  const unary = (): ScimFilter => {
    if (isWord('not')) {
      at++
      expect('(')
      const inner = or()
      expect(')')
      return { op: 'not', filter: inner }
    }
    if (isWord('(')) {
      at++
      const inner = or()
      expect(')')
      return inner
    }
    const path = next()
    if (path.quoted || '()[]'.includes(path.text)) throw invalid(`Expected an attribute, found '${path.text}'.`)
    if (isWord('[')) {
      at++
      const inner = or()
      expect(']')
      return { op: 'valuePath', path: path.text, filter: inner }
    }
    const op = next()
    const name = op.text.toLowerCase()
    if (!op.quoted && name === 'pr') return { op: 'pr', path: path.text }
    if (op.quoted || !COMPARISONS.has(name)) throw invalid(`'${op.text}' is not an operator.`)
    return { op: name as 'eq', path: path.text, value: value(next()) }
  }
  const tree = or()
  if (at < tokens.length) throw invalid(`Unexpected '${peek()}'.`)
  return tree
}

function value(token: Token) {
  if (token.quoted) return token.text
  const word = token.text.toLowerCase()
  if (word === 'true') return true
  if (word === 'false') return false
  if (word === 'null') return null
  const number = Number(token.text)
  if (token.text.trim() && Number.isFinite(number)) return number
  throw invalid(`'${token.text}' is not a value: a string needs quotes.`)
}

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

const unknown = (path: string) => invalid(`'${path}' is not an attribute of this resource.`)

function resolve(path: string, kind: ScimResourceKind, parent: ScimAttribute | undefined) {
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
