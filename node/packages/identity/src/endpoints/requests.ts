import { TarsError } from '@leonardopottmayer/tars-core'

export const LIMITS = { username: 256, password: 1024, target: 512, returnUrl: 2048, apiKey: 512 }
export const invalid = (detail: string) => new TarsError('validation', { detail })
export const refused = () => new TarsError('unauthorized', { detail: 'Authentication failed.' })
export const json = (body: unknown, headers: Headers = new Headers()): Response => {
  headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), { status: 200, headers })
}
export const body = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    const value: unknown = await request.json()
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
export const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value : undefined)
export const tooLong = (name: string, value: string | undefined, max: number) => {
  if (value && value.length > max) throw invalid(`${name} cannot exceed ${max} characters.`)
}
