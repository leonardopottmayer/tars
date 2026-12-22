import { X509Certificate } from 'node:crypto'
import { base64url, sha256 } from './hashing.js'

/** Client certificates for mutual TLS (RFC 8705) and the RFC 9440 `Client-Cert` header a reverse proxy forwards. */
export const clientCertificates = {
  headerName: 'client-cert',
  /** BASE64URL(SHA-256(DER)): the `x5t#S256` confirmation of a certificate-bound token. */
  thumbprint: (certificate: X509Certificate) => base64url(sha256(certificate.raw)),
  /** The certificate in a `Client-Cert` value (`:base64:`), or `undefined`. */
  fromHeader(value: string | undefined) {
    if (!value || value.length < 3 || !value.startsWith(':') || !value.endsWith(':')) return undefined
    try {
      return new X509Certificate(Buffer.from(value.slice(1, -1), 'base64'))
    } catch {
      return undefined
    }
  },
  /**
   * Whether the subject is `subjectDn` (RFC 4514), attribute by attribute, values case-insensitively, so order, escaping
   * and spacing don't matter. Attribute names are those of RFC 4514 (and SERIALNUMBER, E); any other is named by its OID.
   */
  subjectMatches(certificate: X509Certificate, subjectDn: string) {
    // Node writes the subject escaped as RFC 2253 says, one RDN a line, the attributes of a multi-valued one joined by +.
    const expected = attributesOf(subjectDn, ',;')
    return expected !== undefined && attributesOf(certificate.subject, '\n') === expected
  },
}

// RFC 4514, section 3, and the names certificates commonly carry, as OpenSSL writes them too.
const ATTRIBUTE_OIDS: Record<string, string> = {
  CN: '2.5.4.3', L: '2.5.4.7', ST: '2.5.4.8', O: '2.5.4.10', OU: '2.5.4.11', C: '2.5.4.6', STREET: '2.5.4.9',
  DC: '0.9.2342.19200300.100.1.25', UID: '0.9.2342.19200300.100.1.1', SERIALNUMBER: '2.5.4.5',
  E: '1.2.840.113549.1.9.1', EMAILADDRESS: '1.2.840.113549.1.9.1',
}

/**
 * The attributes of a distinguished name, as sorted `OID=VALUE` lines, or `undefined` when it names an attribute it
 * can't. RDNs end at an unescaped separator, the attributes of a multi-valued RDN at an unescaped `+`, the type at the
 * first `=`. Escapes (`\,`, `\\`, `\C3\A9`) are undone, values trimmed and upper-cased.
 */
function attributesOf(dn: string, separators: string) {
  const attributes: string[] = []
  let type = ''
  let value: number[] | undefined
  let known = true
  const end = () => {
    const name = type.trim()
    if (name && value) {
      const oid = /^[\d.]+$/.test(name) ? name : ATTRIBUTE_OIDS[name.toUpperCase()]
      known &&= oid !== undefined
      attributes.push(`${oid}=${Buffer.from(value).toString('utf8').trim().toUpperCase()}`)
    }

    type = ''
    value = undefined
  }

  const chars = Array.from(dn) // by code point

  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!
    if (c === '\\' && i + 1 < chars.length) {
      const hex = chars.slice(i + 1, i + 3).join('')
      const bytes = /^[0-9a-f]{2}$/i.test(hex) ? [parseInt(hex, 16)] : [...Buffer.from(chars[i + 1]!)]
      i += /^[0-9a-f]{2}$/i.test(hex) ? 2 : 1
      if (value) value.push(...bytes)
      else type += Buffer.from(bytes).toString('utf8')
    } else if (c === '=' && !value) value = []
    else if (c === '+' || separators.includes(c)) end()
    else if (value) value.push(...Buffer.from(c))
    else type += c
  }

  end()

  return known ? attributes.sort().join('\n') : undefined
}
