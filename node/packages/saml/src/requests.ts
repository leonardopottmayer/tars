import { createVerify, X509Certificate } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'
import { DOMParser, type Element } from '@xmldom/xmldom'

export const SAML_ALGORITHMS = {
  rsaSha256: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  ecdsaSha256: 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256',
} as const

/** An `AuthnRequest`'s fields (spec/saml.md, "The request"). */
export interface SamlAuthnRequest {
  id: string
  issuer: string
  destination?: string
  assertionConsumerServiceUrl?: string
  assertionConsumerServiceIndex?: number
  forceAuthn: boolean
  isPassive: boolean
  nameIdFormat?: string
  issueInstant: Date
}

const PROTOCOL = 'urn:oasis:names:tc:SAML:2.0:protocol'
const ASSERTION = 'urn:oasis:names:tc:SAML:2.0:assertion'
// Far above any real AuthnRequest; stops a deflate bomb.
const MAX_XML_BYTES = 64 * 1024

/** The XML of an HTTP-Redirect `SAMLRequest` (already URL-decoded): base64, then raw DEFLATE. Throws on anything else. */
export const inflate = (samlRequest: string) => inflateRawSync(Buffer.from(samlRequest, 'base64'), { maxOutputLength: MAX_XML_BYTES }).toString('utf8')

/** The XML of an HTTP-POST `SAMLRequest`: base64. */
export function decode(samlRequest: string) {
  const bytes = Buffer.from(samlRequest, 'base64')
  if (bytes.length > MAX_XML_BYTES) throw new Error('The request is too large.')
  return bytes.toString('utf8')
}

/** The request's fields; throws when it is not a SAML 2.0 `AuthnRequest` with an `ID`, an `Issuer` and an `IssueInstant`. */
export function parseAuthnRequest(xml: string): SamlAuthnRequest {
  const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement
  if (!root || root.namespaceURI !== PROTOCOL || root.localName !== 'AuthnRequest' || root.getAttribute('Version') !== '2.0')
    throw new Error('Not a SAML 2.0 AuthnRequest.')

  const child = (ns: string, name: string) => Array.from(root.childNodes).find((n) => n.namespaceURI === ns && (n as Element).localName === name) as Element | undefined
  const attribute = (name: string) => root.getAttribute(name) ?? undefined
  const flag = (name: string) => ['true', '1'].includes(attribute(name) ?? '')
  const id = attribute('ID')
  const issuer = child(ASSERTION, 'Issuer')?.textContent?.trim()
  const instant = attribute('IssueInstant')
  if (!id || !issuer || !instant) throw new Error('The request needs an ID, an Issuer and an IssueInstant.')

  const index = attribute('AssertionConsumerServiceIndex')
  if (index !== undefined && !/^\d+$/.test(index)) throw new Error('AssertionConsumerServiceIndex is not a number.')

  const issueInstant = new Date(instant)
  if (Number.isNaN(issueInstant.getTime())) throw new Error('IssueInstant is not a time.')

  return {
    id,
    issuer,
    destination: attribute('Destination'),
    assertionConsumerServiceUrl: attribute('AssertionConsumerServiceURL'),
    assertionConsumerServiceIndex: index === undefined ? undefined : Number(index),
    forceAuthn: flag('ForceAuthn'),
    isPassive: flag('IsPassive'),
    nameIdFormat: child(PROTOCOL, 'NameIDPolicy')?.getAttribute('Format') ?? undefined,
    issueInstant,
  }
}

/**
 * Checks an HTTP-Redirect signature (Bindings, section 3.4.4.1): over `SAMLRequest=…&RelayState=…&SigAlg=…` with the
 * values exactly as encoded in `rawQuery` (without its leading `?`), in that order. RSA or ECDSA with SHA-256 only.
 */
export function verifyRedirectSignature(rawQuery: string, certificatePem: string) {
  const raw = new Map<string, string | undefined>()
  for (const part of rawQuery.replace(/^\?/, '').split('&')) {
    const eq = part.indexOf('=')
    const key = eq < 0 ? part : part.slice(0, eq)
    raw.set(key, raw.has(key) || eq < 0 ? undefined : part.slice(eq + 1))
  }

  const request = raw.get('SAMLRequest')
  const sigAlg = raw.get('SigAlg')
  const signature = raw.get('Signature')
  if (!request || !sigAlg || !signature) return false

  const algorithm = decodeURIComponent(sigAlg)
  if (algorithm !== SAML_ALGORITHMS.rsaSha256 && algorithm !== SAML_ALGORITHMS.ecdsaSha256) return false

  const relay = raw.get('RelayState')
  const signed = `SAMLRequest=${request}${relay === undefined ? '' : `&RelayState=${relay}`}&SigAlg=${sigAlg}`

  try {
    // ECDSA signatures here are DER, as .NET's Rfc3279DerSequence: node's default.
    return createVerify('sha256').update(signed).verify(new X509Certificate(certificatePem).publicKey, Buffer.from(decodeURIComponent(signature), 'base64'))
  } catch {
    return false
  }
}
