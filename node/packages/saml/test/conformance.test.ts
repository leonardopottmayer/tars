import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { inflate, parseAuthnRequest, verifyRedirectSignature } from '../src/index.js'

type Case = Record<string, any>
const v = vectors<Record<string, any>>('saml')

describe('spec/conformance/saml.json', () => {
  it.each(v.requests as Case[])('decodes $reason', (c) => {
    const xml = inflate(c.SAMLRequest)
    expect(xml).toBe(c.xml)
    const { issueInstant, assertionConsumerServiceIndex, ...fields } = parseAuthnRequest(xml)
    expect({ ...fields, assertionConsumerServiceIndex: assertionConsumerServiceIndex ?? null, destination: fields.destination ?? null, assertionConsumerServiceUrl: fields.assertionConsumerServiceUrl ?? null, nameIdFormat: fields.nameIdFormat ?? null }).toEqual(c.fields)
    expect(issueInstant.toISOString()).toBe(new Date(v.now).toISOString())
  })

  it.each(v.signatures as Case[])('signature: $reason', (c) => expect(verifyRedirectSignature(c.query, v.spCertificate)).toBe(!c.fails))
})
