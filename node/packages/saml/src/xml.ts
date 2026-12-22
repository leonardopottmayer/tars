import { randomBytes } from 'node:crypto'

export const xml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
export const newId = () => `_${randomBytes(16).toString('hex')}`
export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
