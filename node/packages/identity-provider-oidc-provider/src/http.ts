import type { IncomingMessage } from 'node:http'
import type { KoaContextWithOIDC } from 'oidc-provider'

export function autoSubmit(ctx: KoaContextWithOIDC, form: string) {
  ctx.type = 'html'
  ctx.body = `<!DOCTYPE html><html><body onload="document.forms[0].submit()">${form}<noscript><button form="op.deviceInputForm">Continue</button></noscript></body></html>`
}

export const readJson = async (req: IncomingMessage) => {
  const chunks: Buffer[] = []
  let size = 0

  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 16 * 1024) return undefined
    chunks.push(chunk as Buffer)
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    return undefined
  }
}
