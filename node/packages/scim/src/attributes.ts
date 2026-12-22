import { ATTRIBUTES, SCHEMAS, type ScimAttribute } from './schemas.js'
import type { ScimResourceKind } from './models.js'

type Json = Record<string, unknown>

export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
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
