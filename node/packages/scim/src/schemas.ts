export const SCHEMAS = {
  user: 'urn:ietf:params:scim:schemas:core:2.0:User',
  group: 'urn:ietf:params:scim:schemas:core:2.0:Group',
  enterpriseUser: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
  listResponse: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
  patchOp: 'urn:ietf:params:scim:api:messages:2.0:PatchOp',
  error: 'urn:ietf:params:scim:api:messages:2.0:Error',
} as const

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
