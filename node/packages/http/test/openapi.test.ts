import 'reflect-metadata'
import swagger from '@fastify/swagger'
import { Controller, Get, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { DECIMAL_SCHEMA, envelopeSchema, type OpenApiDocument, PROBLEM_SCHEMA, withTarsErrors } from '../src/openapi.js'

const PROBLEM_REF = { 'application/problem+json': { schema: { $ref: '#/components/schemas/HttpProblem' } } }
const ALL = ['400', '401', '403', '404', '409', '422', '500']

describe('withTarsErrors', () => {
  it('adds the Problem Details schema once and a response per status, keeping the ones declared', () => {
    const declared = { description: 'No such order', content: { 'application/json': {} } }
    const doc: OpenApiDocument = {
      openapi: '3.1.0',
      paths: { '/orders/{id}': { get: { responses: { 200: { description: 'OK' }, 404: declared } }, parameters: [] } },
    }

    withTarsErrors(doc)

    const responses = (doc.paths!['/orders/{id}']!.get as { responses: Record<string, unknown> }).responses
    expect(Object.keys(responses)).toEqual(['200', ...ALL])
    expect(responses[404]).toBe(declared)
    expect(responses[422]).toEqual({ description: 'Unprocessable Content', content: PROBLEM_REF })
    expect(doc.components!.schemas!.HttpProblem).toBe(PROBLEM_SCHEMA)
    expect(withTarsErrors(structuredClone(doc))).toEqual(doc)
  })

  it('documents only the statuses it is given', () => {
    const doc = withTarsErrors({ paths: { '/a': { post: {} } } }, { statuses: [429, 400] })
    expect(Object.keys((doc.paths!['/a']!.post as { responses: object }).responses)).toEqual(['400', '429'])
  })

  it('describes the envelope and decimals', () => {
    expect(envelopeSchema(DECIMAL_SCHEMA)).toMatchObject({ required: ['success', 'data'], properties: { data: { type: 'string', pattern: expect.any(String) } } })
    expect(new RegExp(DECIMAL_SCHEMA.pattern as string).test('149.90')).toBe(true)
  })
})

describe('generators', () => {
  const check = (doc: OpenApiDocument, path: string) => {
    const responses = (doc.paths![path]!.get as { responses: Record<string, { content?: unknown }> }).responses
    for (const status of ALL) expect(responses[status]?.content).toEqual(PROBLEM_REF)
    expect(doc.components!.schemas!.HttpProblem).toBeDefined()
  }

  it('@fastify/swagger', async () => {
    const app = Fastify()
    await app.register(swagger, {
      openapi: { openapi: '3.1.0', info: { title: 'Orders', version: '1' } },
      transformObject: (d) => withTarsErrors('openapiObject' in d ? d.openapiObject : d.swaggerObject),
    })
    app.get('/orders', { schema: { response: { 200: { type: 'array', items: { type: 'string' } } } } }, async () => [])
    await app.ready()
    check(app.swagger() as OpenApiDocument, '/orders')
    await app.close()
  })

  it('@nestjs/swagger', async () => {
    @Controller('orders')
    class OrdersController {
      @Get()
      list() {
        return []
      }
    }
    @Module({ controllers: [OrdersController] })
    class AppModule {}
    const app = await NestFactory.create(AppModule, { logger: false })
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('Orders').build())
    check(withTarsErrors(doc) as unknown as OpenApiDocument, '/orders')
    await app.close()
  })
})
