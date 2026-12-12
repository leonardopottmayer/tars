import 'reflect-metadata'
import { CACHE, memoryCacheDescriptors, type Cache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/node'
import { toProviders } from '@leonardopottmayer/tars-di/nest'
import { notFound } from '@leonardopottmayer/tars-core'
import { TarsExceptionFilter } from '@leonardopottmayer/tars-http/nest'
import { Controller, Get, Inject, type MiddlewareConsumer, Module, type NestModule, Param } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { correlationFields } from '@leonardopottmayer/tars-observability'
import { bearer, requireUser } from '@leonardopottmayer/tars-user-context'
import { tarsUser } from '@leonardopottmayer/tars-user-context/node'
import { pino } from 'pino'

const log = pino({ mixin: correlationFields })

@Controller()
class HelloController {
  constructor(@Inject(CACHE.key) private readonly cache: Cache) {}

  @Get('hello')
  async hello() {
    const correlationId = currentContext()?.correlationId
    const greeting = await this.cache.getOrSet('greeting', async () => `hello from ${correlationId}`)
    log.info({ greeting }, 'said hello')
    return { correlationId, greeting }
  }

  @Get('me')
  me() {
    const { id, clientId } = requireUser()
    return { id, clientId }
  }

  @Get('orders/:id')
  order(@Param('id') id: string) {
    throw notFound('Orders.NotFound', `Order ${id} not found.`)
  }
}

@Module({ controllers: [HelloController], providers: toProviders(memoryCacheDescriptors()) })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(tarsContext(), tarsUser(bearer({ issuer: process.env.AUTH_ISSUER ?? 'http://localhost:4000', audience: 'orders-api' }))).forRoutes(HelloController)
  }
}

export async function createApp() {
  const app = await NestFactory.create(AppModule, { logger: false })
  app.useGlobalFilters(new TarsExceptionFilter())
  return app
}
