import * as samlify from 'samlify'
import { CLOCK_SKEW, CONTEXTS, RESPONSE_LIFETIME, STATUS } from './constants.js'
import type { SamlOptions, SamlServiceProvider } from './options.js'
import type { Pending } from './sign-in.js'
import { iso, newId, xml } from './xml.js'

/** Builds the Responses the identity provider posts: the Assertion always signed, the Response when the SP asks. */
export function responseBuilder(
  options: Pick<SamlOptions, 'signingKeyPem'>,
  { entityId, signatureAlgorithm, certificate, now }: { entityId: string; signatureAlgorithm: string; certificate: string; now: () => number },
) {
  const sign = (message: string, element: 'Assertion' | 'Response') => {
    const path = element === 'Assertion' ? "/*[local-name(.)='Response']/*[local-name(.)='Assertion']" : "/*[local-name(.)='Response']"
    return samlify.SamlLib.constructSAMLSignature({
      rawSamlMessage: message,
      referenceTagXPath: path,
      privateKey: options.signingKeyPem,
      signatureAlgorithm,
      signingCert: certificate,
      isBase64Output: false,
      signatureConfig: { prefix: 'ds', location: { reference: `${path}/*[local-name(.)='Issuer']`, action: 'after' } },
      transformationAlgorithms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
    })
  }

  /** The Response: a signed assertion for `subject`, or only a status when `error` says why not. */
  const response = (p: Pending, sp: SamlServiceProvider, outcome: { error: [string, string] } | { nameId: string; authTime: number; amr: string[]; claims: Record<string, unknown> }) => {
    const at = now()
    const inResponseTo = p.requestId ? ` InResponseTo="${xml(p.requestId)}"` : ''
    const head = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${newId()}" Version="2.0" IssueInstant="${iso(at)}" Destination="${xml(p.acs)}"${inResponseTo}><saml:Issuer>${xml(entityId)}</saml:Issuer>`

    if ('error' in outcome) {
      const [top, second] = outcome.error
      return `${head}<samlp:Status><samlp:StatusCode Value="${STATUS}${top}"><samlp:StatusCode Value="${STATUS}${second}"/></samlp:StatusCode></samlp:Status></samlp:Response>`
    }

    const expires = iso(at + RESPONSE_LIFETIME * 1000)
    const attributes = Object.entries(sp.attributes ?? {}).flatMap(([claim, name]) => {
      const value = outcome.claims[claim]
      if (value === undefined || value === null) return []
      return [`<saml:Attribute Name="${xml(name)}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">${[value].flat().map((v) => `<saml:AttributeValue>${xml(String(v))}</saml:AttributeValue>`).join('')}</saml:Attribute>`]
    })

    const context = outcome.amr.length === 1 && outcome.amr[0] === 'pwd' ? CONTEXTS.password : CONTEXTS.unspecified
    const assertion =
      `<saml:Assertion ID="${newId()}" Version="2.0" IssueInstant="${iso(at)}"><saml:Issuer>${xml(entityId)}</saml:Issuer>` +
      `<saml:Subject><saml:NameID Format="${xml(p.nameIdFormat)}">${xml(outcome.nameId)}</saml:NameID>` +
      `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${expires}" Recipient="${xml(p.acs)}"${inResponseTo}/></saml:SubjectConfirmation></saml:Subject>` +
      `<saml:Conditions NotBefore="${iso(at - CLOCK_SKEW * 1000)}" NotOnOrAfter="${expires}"><saml:AudienceRestriction><saml:Audience>${xml(sp.entityId)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
      `<saml:AuthnStatement AuthnInstant="${iso(outcome.authTime * 1000)}" SessionIndex="${newId()}"><saml:AuthnContext><saml:AuthnContextClassRef>${context}</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
      (attributes.length ? `<saml:AttributeStatement>${attributes.join('')}</saml:AttributeStatement>` : '') +
      `</saml:Assertion>`

    const signed = sign(`${head}<samlp:Status><samlp:StatusCode Value="${STATUS}Success"/></samlp:Status>${assertion}</samlp:Response>`, 'Assertion')

    return sp.signResponse ? sign(signed, 'Response') : signed
  }

  return response
}

export type ResponseBuilder = ReturnType<typeof responseBuilder>
