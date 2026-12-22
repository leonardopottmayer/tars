import { get } from './attributes.js'
import { ScimError } from './errors.js'
import type { ScimGroup, ScimUser } from './models.js'
import { SCHEMAS } from './schemas.js'
import { strip, type Json } from './to-json.js'

const invalidValue = (detail: string) => new ScimError(400, 'invalidValue', detail)

function text(json: unknown, name: string): string | undefined {
  const v = get(json, name)
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw invalidValue(`${name} is a string.`)
  return v
}

function flag(json: unknown, name: string): boolean | undefined {
  const v = get(json, name)
  if (v === undefined || v === null) return undefined
  if (typeof v === 'boolean') return v
  // Entra sends "True" and "False" as strings for active.
  if (typeof v === 'string' && /^(true|false)$/i.test(v)) return v.toLowerCase() === 'true'

  throw invalidValue(`${name} is a boolean.`)
}

function items(json: unknown, name: string): Json[] {
  const v = get(json, name)
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw invalidValue(`${name} is a list.`)
  return v.map((i) => (i && typeof i === 'object' && !Array.isArray(i) ? (i as Json) : (() => { throw invalidValue(`Every ${name} value is an object.`) })()))
}

const required = (json: unknown, name: string) => text(json, name) || (() => { throw invalidValue(`${name} is required.`) })()

/** A user from a request's JSON. Only the attributes spec/scim.md lists are kept; names are case-insensitive. */
export function toUser(json: unknown, id: string, created: Date, lastModified: Date): ScimUser {
  const name = get(json, 'name')
  const emails = items(json, 'emails').map((e) => strip({ value: text(e, 'value') ?? (() => { throw invalidValue('Every e-mail needs a value.') })(), type: text(e, 'type'), primary: flag(e, 'primary') || undefined }))
  if (emails.filter((e) => e.primary).length > 1) throw invalidValue('At most one e-mail is primary.')

  const extension = get(json, SCHEMAS.enterpriseUser)

  return strip({
    id,
    externalId: text(json, 'externalId'),
    userName: required(json, 'userName'),
    name: name && typeof name === 'object' ? strip({ givenName: text(name, 'givenName'), familyName: text(name, 'familyName'), formatted: text(name, 'formatted') }) : undefined,
    displayName: text(json, 'displayName'),
    emails,
    active: flag(json, 'active') ?? true,
    enterprise: extension && typeof extension === 'object'
      ? strip({ employeeNumber: text(extension, 'employeeNumber'), department: text(extension, 'department'), managerId: text(get(extension, 'manager'), 'value') })
      : undefined,
    created,
    lastModified,
  })
}

export function toGroup(json: unknown, id: string, created: Date, lastModified: Date): ScimGroup {
  return strip({
    id,
    externalId: text(json, 'externalId'),
    displayName: required(json, 'displayName'),
    members: items(json, 'members').map((m) => strip({ value: text(m, 'value') ?? (() => { throw invalidValue('Every member needs a value.') })(), display: text(m, 'display') })),
    created,
    lastModified,
  })
}
