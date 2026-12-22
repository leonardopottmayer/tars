import { PROBLEM_CONTENT_TYPE, type HttpProblem } from '@leonardopottmayer/tars-core'
import type { ErrorRequestHandler, RequestHandler, Response } from 'express'
import { envelope, type HttpOptions, problemForError, problemForPath, tarsJsonReplacer } from './index.js'

const send = (res: Response, body: HttpProblem) => res.status(body.status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(body))

/** The error handler: register it last, `app.use(tarsErrors())`. Answers everything thrown as Problem Details. */
export const tarsErrors =
  (options: HttpOptions = {}): ErrorRequestHandler =>
  (error, req, res, next) => {
    if (res.headersSent) return next(error)
    send(res, problemForError(error, req.path, options))
  }

/** The answer when no route matched: register it after the routes, before `tarsErrors`. */
export const tarsNotFound =
  (options: HttpOptions = {}): RequestHandler =>
  (req, res) =>
    send(res, problemForPath(404, req.path, options))

/**
 * Wraps successful JSON answers in the envelope; a 204 becomes a 200 with `data: null` (a 204 has no body). Mount it
 * on the app or on the routers that use it; errors are never wrapped.
 */
export const tarsEnvelope =
  (options: HttpOptions = {}): RequestHandler =>
  (_req, res, next) => {
    const json = res.json.bind(res)
    res.json = (body) => (res.statusCode < 300 ? json(envelope(body, options)) : json(body))

    const end = res.end.bind(res) as (...args: unknown[]) => Response
    res.end = ((...args: unknown[]) => {
      if (res.statusCode !== 204) return end(...args)
      res.status(200).type('application/json')
      return end(JSON.stringify(envelope(null, options)))
    }) as Response['end']

    next()
  }

/** Makes `res.json` follow the spec's JSON conventions (a bigint as a string): `useTarsJson(app)`. */
export const useTarsJson = (app: { set(setting: string, value: unknown): unknown }) => app.set('json replacer', tarsJsonReplacer)
