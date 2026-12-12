import 'reflect-metadata'
import { Body, Controller, Get, HttpCode, Module, Param, Post, UseInterceptors } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { it } from 'vitest'
import { TarsEnvelopeInterceptor, TarsExceptionFilter, useTarsJson } from '../src/nest.js'
import { checkAdapter, handlers } from './scenario.js'

@Controller()
class RootController {
  @Get('typed/:type') typed(@Param('type') type: string) {
    return handlers.typed(type)
  }
  @Get('boom') boom() {
    return handlers.boom()
  }
  @Post('orders') order(@Body() body: unknown) {
    return handlers.order(body)
  }
  @Get('big') big() {
    return handlers.big()
  }
  @Get('plain') plain() {
    return handlers.item()
  }
}

@Controller('env')
@UseInterceptors(new TarsEnvelopeInterceptor())
class EnvelopeController {
  @Get('item') item() {
    return handlers.item()
  }
  @Get('none') @HttpCode(204) none() {}
  @Get('fail') fail() {
    return handlers.fail()
  }
}

@Module({ controllers: [RootController, EnvelopeController] })
class AppModule {}

it('nest', async () => {
  const app = await NestFactory.create(AppModule, { logger: false })
  app.useGlobalFilters(new TarsExceptionFilter())
  useTarsJson(app)
  await app.listen(0)
  try {
    await checkAdapter(`http://localhost:${(app.getHttpServer().address() as { port: number }).port}`)
  } finally {
    await app.close()
  }
})
