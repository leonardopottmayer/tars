import { PROBLEM_CONTENT_TYPE } from '@leonardopottmayer/tars-core'
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { envelope, type HttpOptions, problemForError, problemForPath, stringify } from './index.js'

const path = (req: FastifyRequest) => req.url.split('?')[0]

/**
 * Error and not-found handlers for the whole app, and replies serialized with the spec's JSON conventions:
 * `await app.register(tarsHttp, options)`. Fastify's schema validation errors keep a pointer per field.
 */
export function tarsHttp(app: FastifyInstance, options: HttpOptions, done: () => void): void {
  app.setReplySerializer((payload) => stringify(payload))
  app.setErrorHandler((error: FastifyError, req, reply) => {
    const body = problemForError(error, path(req), options)
    if (error.validation && body.status === 400)
      body.errors = error.validation.map((v) => ({ pointer: '#' + v.instancePath, detail: v.message ?? 'Invalid value.' }))
    void reply.code(body.status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(body))
  })

  app.setNotFoundHandler((req, reply) => {
    void reply.code(404).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(problemForPath(404, path(req), options)))
  })

  done()
}
// Applies to the app that registers it, not only to a child scope.
Object.assign(tarsHttp, { [Symbol.for('skip-override')]: true })

/**
 * Wraps successful JSON answers in the envelope, in the scope it is registered in (the whole app, or a plugin with
 * some routes). A 204 becomes a 200 with `data: null`. Errors are never wrapped.
 */
export function tarsEnvelope(app: FastifyInstance, options: HttpOptions, done: () => void): void {
  app.addHook('onSend', async (_req, reply: FastifyReply, payload) => {
    if (reply.statusCode === 204) {
      void reply.code(200).type('application/json')
      return stringify(envelope(null, options))
    }

    const json = String(reply.getHeader('content-type') ?? '').startsWith('application/json')
    if (reply.statusCode >= 300 || !json || typeof payload !== 'string') return payload

    return stringify(envelope(JSON.parse(payload), options))
  })
  done()
}

// Applies to the scope that registers it (and its children), not to a scope of its own.
Object.assign(tarsEnvelope, { [Symbol.for('skip-override')]: true })
