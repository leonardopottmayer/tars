import type { IncomingMessage } from 'node:http'
import type { RequestHandler } from 'express'
import { headerFields, type WebhookReceiver } from './index.js'

type WithRawBody = IncomingMessage & { rawBody?: Buffer }

/** Keeps the bytes of the body for the signature: `express.json({ verify: keepRawBody })`. NestJS: `rawBody: true`. */
export const keepRawBody = (req: IncomingMessage, _res: unknown, buffer: Buffer): void => {
  ;(req as WithRawBody).rawBody = buffer
}

/**
 * Receives webhooks from `source` on an Express route (or a NestJS one): mount it after the body parser. A duplicate
 * is answered 204 without running the route; a failed verification goes to `next`, for tars-http's `tarsErrors` to
 * answer 401. When the route answers other than 2xx, or the connection closes first, the id is released for the retry.
 */
export function webhook(receiver: WebhookReceiver, source: string): RequestHandler {
  return (req, res, next) => {
    const raw = (req as WithRawBody).rawBody
    if (raw === undefined && req.body !== undefined)
      return next(new Error('webhook: the raw body is missing; parse with express.json({ verify: keepRawBody }) (NestJS: rawBody: true).'))

    receiver
      .begin(source, { method: req.method, url: `${req.protocol}://${req.get('host')}${req.originalUrl}`, headers: headerFields(req.rawHeaders), body: raw ?? new Uint8Array() })
      .then((decision) => {
        if (decision.action === 'duplicate') return void res.status(204).end()

        let finished = false
        res.on('finish', () => {
          finished = true
          void decision.finish(res.statusCode >= 200 && res.statusCode <= 299)
        })

        res.on('close', () => void (finished || decision.finish(false)))
        next()
      }, next)
  }
}
