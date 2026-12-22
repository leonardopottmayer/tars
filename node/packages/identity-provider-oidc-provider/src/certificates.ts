import { X509Certificate } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { clientCertificates } from '@leonardopottmayer/tars-identity-provider'
import type { IdentityProviderOptions } from './options.js'

/** Reads a request's client certificate: from the TLS connection, or from `Client-Cert` when that header is trusted. */
export function certificateReader(options: Pick<IdentityProviderOptions, 'trustClientCertHeader'>) {
  const certificateOf = (req: IncomingMessage) => {
    if (options.trustClientCertHeader) return clientCertificates.fromHeader([req.headers['client-cert']].flat()[0] || undefined)
    const peer = (req.socket as { getPeerCertificate?: (detailed: boolean) => { raw?: Buffer } }).getPeerCertificate?.(true)
    return peer?.raw ? new X509Certificate(peer.raw) : undefined
  }
  return certificateOf
}
