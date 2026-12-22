import { ATTRIBUTES, SCHEMAS, type ScimAttribute } from './schemas.js'
import { MAX_RESULTS } from './service.js'
import { strip, type Json } from './to-json.js'

/** The discovery documents (RFC 7644, section 4). */
export const scimDiscovery = {
  serviceProviderConfig: (baseUrl: string) => ({
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_RESULTS },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [{ type: 'oauthbearertoken', name: 'OAuth Bearer Token', description: 'An access token with the scim scope.' }],
    meta: { resourceType: 'ServiceProviderConfig', location: `${baseUrl}/ServiceProviderConfig` },
  }),
  resourceTypes: (baseUrl: string) =>
    listOf([
      resourceType('User', '/Users', SCHEMAS.user, baseUrl, [{ schema: SCHEMAS.enterpriseUser, required: false }]),
      resourceType('Group', '/Groups', SCHEMAS.group, baseUrl),
    ]),
  schemas: (baseUrl: string) =>
    listOf([
      schema(SCHEMAS.user, 'User', ATTRIBUTES.user, baseUrl),
      schema(SCHEMAS.enterpriseUser, 'EnterpriseUser', ATTRIBUTES.enterpriseUser, baseUrl),
      schema(SCHEMAS.group, 'Group', ATTRIBUTES.group, baseUrl),
    ]),
}

const listOf = (resources: Json[]) => ({ schemas: [SCHEMAS.listResponse], totalResults: resources.length, startIndex: 1, itemsPerPage: resources.length, Resources: resources })
const resourceType = (name: string, endpoint: string, schemaId: string, baseUrl: string, schemaExtensions?: Json[]) =>
  strip({
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: name, name, endpoint, schema: schemaId, schemaExtensions,
    meta: { resourceType: 'ResourceType', location: `${baseUrl}/ResourceTypes/${name}` },
  })
const schema = (id: string, name: string, attributes: ScimAttribute[], baseUrl: string) => ({
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'],
  id,
  name,
  // meta is common to every resource (RFC 7643, section 3.1), not part of a schema.
  attributes: attributes.filter((a) => a.name !== 'meta').map(attribute),
  meta: { resourceType: 'Schema', location: `${baseUrl}/Schemas/${id}` },
})
const attribute = (a: ScimAttribute): Json =>
  strip({
    name: a.name, type: a.type, multiValued: !!a.multiValued, required: !!a.required, caseExact: !!a.caseExact,
    mutability: a.readOnly ? 'readOnly' : 'readWrite', returned: 'default',
    uniqueness: a.name === 'id' ? 'global' : (a.name === 'userName' || a.name === 'displayName') && a.required ? 'server' : 'none',
    subAttributes: a.sub?.map(attribute),
  })
