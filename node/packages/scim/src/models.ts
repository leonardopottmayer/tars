export interface ScimReference {
  value: string
  display?: string
}

export interface ScimUser {
  id: string
  externalId?: string
  userName: string
  name?: { givenName?: string; familyName?: string; formatted?: string }
  displayName?: string
  emails: { value: string; type?: string; primary?: boolean }[]
  active: boolean
  enterprise?: { employeeNumber?: string; department?: string; managerId?: string }
  created: Date
  lastModified: Date
}

export interface ScimGroup {
  id: string
  externalId?: string
  displayName: string
  members: ScimReference[]
  created: Date
  lastModified: Date
}

export interface ScimPage<T> {
  totalResults: number
  resources: T[]
}

/** A parsed filter (RFC 7644, section 3.4.2.2): the tree spec/scim.md fixes. `path` keeps its spelling. */
export type ScimFilter =
  | { op: 'eq' | 'ne' | 'co' | 'sw' | 'ew' | 'gt' | 'ge' | 'lt' | 'le'; path: string; value: string | number | boolean | null }
  | { op: 'pr'; path: string }
  | { op: 'and' | 'or'; left: ScimFilter; right: ScimFilter }
  | { op: 'not'; filter: ScimFilter }
  | { op: 'valuePath'; path: string; filter: ScimFilter }

export type ScimResourceKind = 'user' | 'group'
