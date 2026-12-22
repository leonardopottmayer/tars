import { PROBLEM_CONTENT_TYPE } from '@leonardopottmayer/tars-core'
import { type ArgumentsHost, type CallHandler, type ExceptionFilter, type ExecutionContext, HttpException, type NestInterceptor } from '@nestjs/common'
import { map, type Observable } from 'rxjs'
import { envelope, type HttpOptions, problemForError, problemForPath, stringify, tarsJsonReplacer } from './index.js'

interface AnyResponse {
  // Express
  status?(code: number): AnyResponse
  setHeader?(name: string, value: string): void
  // Fastify
  code?(code: number): AnyResponse
  header?(name: string, value: string): AnyResponse
  send(body: string): unknown
}

/**
 * Answers every exception as Problem Details, on the Express or the Fastify platform:
 * `app.useGlobalFilters(new TarsExceptionFilter(options))`. A Nest `HttpException` (no route, a pipe's
 * `BadRequestException`) gets the code of its status; its message isn't exposed.
 */
export class TarsExceptionFilter implements ExceptionFilter {
  constructor(private readonly options: HttpOptions = {}) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp()
    const req = http.getRequest<{ url?: string; originalUrl?: string }>()
    const res = http.getResponse<AnyResponse>()
    const path = (req.originalUrl ?? req.url)?.split('?')[0]
    const body =
      exception instanceof HttpException
        ? problemForPath(exception.getStatus(), path, this.options)
        : problemForError(exception, path, this.options)

    if (res.code) res.code(body.status).header!('content-type', PROBLEM_CONTENT_TYPE).send(JSON.stringify(body))
    else {
      res.status!(body.status).setHeader!('content-type', PROBLEM_CONTENT_TYPE)
      res.send(JSON.stringify(body))
    }
  }
}

/**
 * Wraps what handlers return in the envelope: globally (`app.useGlobalInterceptors(new TarsEnvelopeInterceptor())`) or
 * per controller or route (`@UseInterceptors`). A 204 becomes a 200 with `data: null`. Errors are never wrapped.
 */
export class TarsEnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly options: HttpOptions = {}) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = context.switchToHttp().getResponse<AnyResponse & { statusCode: number }>()
    return next.handle().pipe(
      map((data) => {
        if (res.statusCode === 204) res.code ? res.code(200) : res.status!(200)
        return envelope(data ?? null, this.options)
      }),
    )
  }
}

/** Makes Nest's JSON answers follow the spec's conventions (a bigint as a string), on Express or Fastify. */
export function useTarsJson(app: { getHttpAdapter(): { getInstance(): unknown } }): void {
  const instance = app.getHttpAdapter().getInstance() as { set?(k: string, v: unknown): void; setReplySerializer?(f: (p: unknown) => string): void }
  if (instance.setReplySerializer) instance.setReplySerializer(stringify)
  else instance.set!('json replacer', tarsJsonReplacer)
}
