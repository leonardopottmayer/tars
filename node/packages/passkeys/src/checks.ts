/** A counter above zero must go up; synced passkeys always send zero, so zero after zero passes. */
export const counterMovedOn = (stored: number, received: number): boolean => (stored === 0 && received === 0) || received > stored

export const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b))

export /** The credential id of a WebAuthn response JSON (`rawId`, base64url); `undefined` when it has none. */
function credentialIdOf(responseJson: string): Uint8Array | undefined {
  try {
    const rawId = (JSON.parse(responseJson) as { rawId?: unknown }).rawId
    return typeof rawId === 'string' && rawId ? new Uint8Array(Buffer.from(rawId, 'base64url')) : undefined
  } catch {
    return undefined
  }
}
