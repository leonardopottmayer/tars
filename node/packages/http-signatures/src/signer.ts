import type { SignatureAlgorithmCatalog, SignatureKey } from '@leonardopottmayer/tars-signatures'
import { type HttpMessageSignature, type HttpSignatureInput, type HttpSignatureMessage, param } from './message.js'
import { serializeInput, signatureBase } from './signature-base.js'

/** Signs an HTTP message as RFC 9421 says. */
export interface HttpMessageSigner {
  /** Throws when a covered component can't be read from the message, or `alg` is not the key's algorithm. */
  sign(message: HttpSignatureMessage, input: HttpSignatureInput, key: SignatureKey): HttpMessageSignature
}

/** A signer that signs with the algorithm of the key, found in the catalog. */
export function httpMessageSigner(algorithms: SignatureAlgorithmCatalog): HttpMessageSigner {
  return {
    sign(message, input, key) {
      const alg = param(input, 'alg')
      if (alg !== undefined && alg !== key.algorithm)
        throw new Error(`The alg parameter '${alg}' is not the algorithm of the key '${key.id}' (${key.algorithm}).`)

      const base = signatureBase(message, input)
      const signature = algorithms.get(key.algorithm).sign(Buffer.from(base, 'ascii'), key)

      return {
        signatureInput: `${input.label}=${serializeInput(input)}`,
        signature: `${input.label}=:${Buffer.from(signature).toString('base64')}:`,
        signatureBase: base,
      }
    },
  }
}
