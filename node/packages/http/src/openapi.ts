import { DECIMAL_PATTERN, type ErrorType, PROBLEM_CONTENT_TYPE, problem, statusFor } from '@leonardopottmayer/tars-core'

/** A JSON Schema as OpenAPI 3.1 writes it. */
export type JsonSchema = Record<string, unknown>

/** The parts of an OpenAPI 3.x document this module reads and writes; any generator's output fits. */
export interface OpenApiDocument {
  paths?: Record<string, Record<string, unknown> | undefined>
  components?: { schemas?: Record<string, unknown>; [key: string]: unknown }
  [key: string]: unknown
}

/** The Problem Details body (spec/http-responses.md): RFC 9457 members plus `code`, `errors` and `traceId`. */
export const PROBLEM_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['type', 'title', 'status', 'code'],
  properties: {
    type: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'integer', format: 'int32' },
    detail: { type: 'string' },
    instance: { type: 'string' },
    code: { type: 'string' },
    errors: {
      type: 'array',
      items: {
        type: 'object',
        required: ['pointer', 'detail'],
        properties: { pointer: { type: 'string' }, detail: { type: 'string' }, code: { type: 'string' } },
      },
    },
    traceId: { type: 'string' },
  },
}

/** A decimal as the spec writes it (`"149.90"`), for a property's schema. */
export const DECIMAL_SCHEMA: JsonSchema = { type: 'string', pattern: DECIMAL_PATTERN.source }

/** An integer past 2^53 as the spec writes it: a string. */
export const INT64_SCHEMA: JsonSchema = { type: 'string', format: 'int64', pattern: '^-?(0|[1-9][0-9]*)$' }

/** The success envelope (`{ success, data, traceId? }`) around `data`, for applications that turn it on. */
export const envelopeSchema = (data: JsonSchema): JsonSchema => ({
  type: 'object',
  required: ['success', 'data'],
  properties: { success: { type: 'boolean', const: true }, data, traceId: { type: 'string' } },
})

const ERROR_TYPES: readonly ErrorType[] = ['validation', 'unauthorized', 'forbidden', 'not-found', 'conflict', 'business', 'unexpected']
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']

export interface TarsErrorsOptions {
  /** The statuses to document. Default: one per error type (400, 401, 403, 404, 409, 422, 500). */
  statuses?: readonly number[]
}

/**
 * Documents the errors every Tars service answers: the `HttpProblem` schema once in the components and, on every
 * operation, a response per status as `application/problem+json`. A status an operation already declares is kept.
 * Changes the document in place and returns it, to fit generator hooks:
 *
 * ```ts
 * // Fastify (@fastify/swagger)
 * app.register(swagger, { openapi: {...}, transformObject: (d) => withTarsErrors('openapiObject' in d ? d.openapiObject : d.swaggerObject) })
 * // NestJS (@nestjs/swagger)
 * SwaggerModule.setup('docs', app, withTarsErrors(SwaggerModule.createDocument(app, config)))
 * ```
 */
export function withTarsErrors<T extends object>(input: T, options: TarsErrorsOptions = {}): T {
  const document = input as OpenApiDocument
  const statuses = [...new Set(options.statuses ?? ERROR_TYPES.map(statusFor))].sort((a, b) => a - b)

  document.components ??= {}
  document.components.schemas ??= {}
  document.components.schemas.HttpProblem ??= PROBLEM_SCHEMA

  const content = { [PROBLEM_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/HttpProblem' } } }
  for (const item of Object.values(document.paths ?? {}))
    for (const method of METHODS) {
      const operation = item?.[method] as { responses?: Record<string, unknown> } | undefined
      if (!operation) continue
      operation.responses ??= {}
      for (const status of statuses)
        operation.responses[status] ??= { description: problem({ status, code: '' }).title, content }
    }

  return input
}
