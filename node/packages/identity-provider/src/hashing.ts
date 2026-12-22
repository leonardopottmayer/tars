import { createHash } from 'node:crypto'

export const base64url = (bytes: Buffer) => bytes.toString('base64url')
export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest()
