import { X509Certificate } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { vectors } from '../../../test-support/conformance.js'
import { clientCertificates, clientIdMetadataUrls, deviceUserCodes, metadataUrls, pkce, redirectUris, verifyDpopProof } from '../src/index.js'

type Case = { reason?: string; fails?: boolean } & Record<string, any>
const v = vectors<Record<string, any>>('identity-provider')

describe('spec/conformance/identity-provider.json', () => {
  it.each(v.pkce as Case[])('pkce: $reason', (c) => {
    if (c.fails) expect(pkce.isValidVerifier(c.verifier)).toBe(false)
    else {
      expect(pkce.challenge(c.verifier)).toBe(c.challenge)
      expect(pkce.verify(c.verifier, c.challenge)).toBe(true)
    }
  })

  it.each(v.redirectUris as Case[])('redirect URIs: $reason', (c) => expect(redirectUris.matches(c.registered, c.requested)).toBe(c.matches))
  it.each(v.registrableRedirectUris as Case[])('registrable: $uri', (c) => expect(redirectUris.isRegistrable(c.uri)).toBe(c.valid))
  it.each(v.clientIdMetadataUrls as Case[])('metadata document URL: $url', (c) => expect(clientIdMetadataUrls.isValid(c.url)).toBe(c.valid))

  it('device user codes', () => {
    expect(deviceUserCodes.alphabet).toBe(v.deviceUserCodes.alphabet)
    for (const c of v.deviceUserCodes.display) expect(deviceUserCodes.display(c.code)).toBe(c.shown)
    for (const c of v.deviceUserCodes.normalize) expect(deviceUserCodes.normalize(c.input)).toBe(c.normalized)
    expect(deviceUserCodes.generate()).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/)
  })

  it.each(v.dpopToken as Case[])('DPoP at the token endpoint: $reason', async (c) => {
    const result = await verifyDpopProof(c.proof, { method: 'POST', url: v.tokenUrl, now: v.now, lifetime: v.proofLifetimeSeconds })
    expect(result).toMatchObject(c.fails ? { valid: false } : { valid: true, jkt: c.jkt })
  })

  it.each(v.dpopResource as Case[])('DPoP at a resource: $reason', async (c) => {
    const result = await verifyDpopProof(c.proof, { method: 'GET', url: c.url, now: v.now, lifetime: v.proofLifetimeSeconds, accessToken: v.accessToken })
    expect(result.valid && result.jkt === c.jkt).toBe(!c.fails)
  })

  it.each(v.certificates as Case[])('certificates: $subjectDn', (c) => {
    const certificate = new X509Certificate(Buffer.from(c.derBase64, 'base64'))
    expect(clientCertificates.thumbprint(certificate)).toBe(c['x5t#S256'])
    expect(clientCertificates.thumbprint(clientCertificates.fromHeader(c.clientCertHeader)!)).toBe(c['x5t#S256'])
    expect(clientCertificates.subjectMatches(certificate, c.subjectDn)).toBe(true)
    expect(clientCertificates.subjectMatches(certificate, 'CN=someone-else,O=Tars Example')).toBe(false)
  })

  it.each(v.resourceMetadataUrls as Case[])('resource metadata: $resource', (c) => expect(metadataUrls.protectedResource(c.resource)).toBe(c.metadata))
  it.each(v.authorizationServerMetadataUrls as Case[])('issuer metadata: $issuer', (c) => {
    expect(metadataUrls.authorizationServer(c.issuer)).toBe(c.oauth)
    expect(metadataUrls.openIdConfiguration(c.issuer)).toBe(c.openid)
  })
})
