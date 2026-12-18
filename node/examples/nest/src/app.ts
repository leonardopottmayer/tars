import 'reflect-metadata'
import { CACHE, memoryCacheDescriptors, type Cache } from '@leonardopottmayer/tars-caching'
import { currentContext } from '@leonardopottmayer/tars-context'
import { tarsContext } from '@leonardopottmayer/tars-context/node'
import { toProviders } from '@leonardopottmayer/tars-di/nest'
import { notFound } from '@leonardopottmayer/tars-core'
import { TarsExceptionFilter } from '@leonardopottmayer/tars-http/nest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Controller, Get, Inject, type MiddlewareConsumer, Module, type NestModule, Param, Req, Res } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { correlationFields } from '@leonardopottmayer/tars-observability'
import { realtimeHub } from '@leonardopottmayer/tars-realtime'
import { attachWebSocket, serverSentEvents } from '@leonardopottmayer/tars-realtime/node'
import { bearer, currentUser, requireUser } from '@leonardopottmayer/tars-user-context'
import { tarsUser } from '@leonardopottmayer/tars-user-context/node'
import { pino } from 'pino'

const log = pino({ mixin: correlationFields })

// Server push (tars-realtime): an event stream and a WebSocket for the signed-in user. The token can come in the query
// string here, since a browser's WebSocket can't send headers.
export const hub = realtimeHub({ handlers: { 'chat.whoami': () => ({ user: currentUser()?.id }) } })
const realtime = () => ({ hub, authenticate: bearer({ issuer: process.env.AUTH_ISSUER ?? 'http://localhost:4000', audience: 'orders-api' }), queryToken: true })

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

  @Get('events')
  events(@Req() req: IncomingMessage, @Res() res: ServerResponse) {
    return serverSentEvents(realtime())(req, res)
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
  attachWebSocket(app.getHttpServer(), '/ws', realtime())
  return app
}
