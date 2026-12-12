import 'reflect-metadata'
import { CACHE, memoryCacheDescriptors, type Cache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/node'
import { toProviders } from '@leonardopottmayer/tars-di/nest'
import { Controller, Get, Inject, type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { correlationFields } from '@leonardopottmayer/tars-observability'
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
}

@Module({ controllers: [HelloController], providers: toProviders(memoryCacheDescriptors()) })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(tarsContext()).forRoutes(HelloController)
  }
}

export const createApp = () => NestFactory.create(AppModule, { logger: false })
