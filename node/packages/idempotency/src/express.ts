import type { IncomingMessage } from 'node:http'
import type { RequestHandler } from 'express'
import { IDEMPOTENCY_KEY_HEADER, type Idempotency, REPLAYED_HEADER } from './index.js'

type WithRawBody = IncomingMessage & { rawBody?: Buffer }

/** Keeps the bytes of the body for the fingerprint: `express.json({ verify: keepRawBody })`. NestJS keeps them with
 * `NestFactory.create(AppModule, { rawBody: true })`. */
export const keepRawBody = (req: IncomingMessage, _res: unknown, buffer: Buffer): void => {
  ;(req as WithRawBody).rawBody = buffer
}

/**
 * Idempotency-Key on an Express route (or a NestJS one, through `consumer.apply(...)`): mount it after the body parser
 * and the user and tenant middlewares. Refusals go to `next`, for tars-http's `tarsErrors` to answer.
 */
export function idempotent(engine: Idempotency, { required = true }: { required?: boolean } = {}): RequestHandler {
  return (req, res, next) => {
    const raw = (req as WithRawBody).rawBody
    const parsed = req.body !== undefined && !(typeof req.body === 'object' && req.body !== null && Object.keys(req.body).length === 0)

    if (raw === undefined && parsed)
      return next(new Error('idempotent: the raw body is missing; parse with express.json({ verify: keepRawBody }) (NestJS: rawBody: true).'))

    engine
      .begin({ method: req.method, target: req.originalUrl, body: raw ?? '', header: req.get(IDEMPOTENCY_KEY_HEADER), required })
      .then((decision) => {
        if (decision.action === 'run-without') return next()

        if (decision.action === 'replay') {
          const { status, contentType, location, body } = decision.response
          res.status(status).set(REPLAYED_HEADER, 'true')
          if (contentType) res.set('content-type', contentType)
          if (location) res.set('location', location)
          return void res.end(Buffer.from(body))
        }

        // Copies what the route writes; the response goes out as usual, and is kept once it finished.
        const chunks: Buffer[] = []
        const copy = (chunk: unknown, encoding?: unknown) => {
          if (chunk != null && typeof chunk !== 'function')
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string, typeof encoding === 'string' ? (encoding as BufferEncoding) : undefined))
        }

        const write = res.write.bind(res) as (...args: unknown[]) => boolean
        const end = res.end.bind(res) as (...args: unknown[]) => typeof res

        res.write = ((...args: unknown[]) => (copy(args[0], args[1]), write(...args))) as typeof res.write
        res.end = ((...args: unknown[]) => (copy(args[0], args[1]), end(...args))) as typeof res.end

        let finished = false
        res.on('finish', () => {
          finished = true
          void decision.finish({
            status: res.statusCode,
            contentType: res.get('content-type') || undefined,
            location: res.get('location') || undefined,
            body: Buffer.concat(chunks),
          })
        })

        res.on('close', () => void (finished || decision.finish(undefined)))
        next()
      }, next)
  }
}
