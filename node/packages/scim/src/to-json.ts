import type { ScimGroup, ScimReference, ScimUser } from './models.js'
import { SCHEMAS } from './schemas.js'

export type Json = Record<string, unknown>
export const strip = <T extends Json>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
const nonEmpty = (o: Json) => (Object.values(o).some((v) => v !== undefined) ? strip(o) : undefined)
const meta = (resourceType: string, created: Date, lastModified: Date, location?: string) =>
  strip({ resourceType, created: created.toISOString(), lastModified: lastModified.toISOString(), location })

/** The user's SCIM JSON; `groups` are the groups it is a member of. */
export function userJson(user: ScimUser, baseUrl?: string, groups: ScimReference[] = []): Json {
  const e = user.enterprise
  return strip({
    schemas: e ? [SCHEMAS.user, SCHEMAS.enterpriseUser] : [SCHEMAS.user],
    id: user.id,
    externalId: user.externalId,
    userName: user.userName,
    name: user.name && nonEmpty(user.name),
    displayName: user.displayName,
    emails: user.emails.length ? user.emails.map((m) => strip({ value: m.value, type: m.type, primary: m.primary || undefined })) : undefined,
    active: user.active,
    groups: groups.length ? groups.map((g) => strip({ ...g })) : undefined,
    [SCHEMAS.enterpriseUser]: e && strip({ employeeNumber: e.employeeNumber, department: e.department, manager: e.managerId === undefined ? undefined : { value: e.managerId } }),
    meta: meta('User', user.created, user.lastModified, baseUrl && `${baseUrl}/Users/${user.id}`),
  })
}

export function groupJson(group: ScimGroup, baseUrl?: string): Json {
  return strip({
    schemas: [SCHEMAS.group],
    id: group.id,
    externalId: group.externalId,
    displayName: group.displayName,
    members: group.members.length ? group.members.map((m) => strip({ ...m })) : undefined,
    meta: meta('Group', group.created, group.lastModified, baseUrl && `${baseUrl}/Groups/${group.id}`),
  })
}
