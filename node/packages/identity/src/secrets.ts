import { createHash, randomBytes } from 'node:crypto'

// Opaque tokens: base64url random bytes; stores keep only an uppercase hex SHA-256, as .NET does.
export const opaque = (bytes: number) => randomBytes(bytes).toString('base64url')
export const hashSecret = (secret: string) => createHash('sha256').update(secret, 'utf8').digest('hex').toUpperCase()
