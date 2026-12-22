import { createPrivateKey, createPublicKey } from 'node:crypto'
import { createLocalJWKSet, type JWK } from 'jose'
import type { IdentityProviderOptions } from './options.js'

/** The signing key as a JWK, and the JWK Set the provider publishes: its public half and `publishedKeys`. */
export function signingKeys(options: Pick<IdentityProviderOptions, 'signingKey' | 'publishedKeys'>) {
  const key = createPrivateKey(options.signingKey.privateKeyPem)
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new TypeError('The signing key is not a P-256 key; ES256 needs P-256.')

  const jwk = { ...(key.export({ format: 'jwk' }) as JWK), kid: options.signingKey.kid, alg: 'ES256', use: 'sig' }
  const { d: _, ...publicJwk } = jwk
  // panva's keystore takes private keys only, so the provider serves the JWK Set itself.
  const published = [publicJwk as JWK]

  for (const k of options.publishedKeys ?? []) {
    const key = createPublicKey(k.publicKeyPem)
    if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new TypeError(`Key '${k.kid}' is not a P-256 key; ES256 needs P-256.`)
    if (published.some((p) => p.kid === k.kid)) throw new TypeError(`The kid '${k.kid}' appears twice.`)
    published.push({ ...(key.export({ format: 'jwk' }) as JWK), kid: k.kid, alg: 'ES256', use: 'sig' })
  }

  const ownKeys = createLocalJWKSet({ keys: published })

  return { jwk, published, ownKeys }
}

export type OwnKeys = ReturnType<typeof signingKeys>['ownKeys']
