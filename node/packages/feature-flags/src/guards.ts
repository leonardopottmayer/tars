import { TarsError, TarsErrorCodes } from '@leonardopottmayer/tars-core'
import type { Client } from '@openfeature/server-sdk'

/** What the guards need from an OpenFeature client: `OpenFeature.getClient()`. */
export type FeatureClient = Pick<Client, 'getBooleanValue'>

/** Goes on, or throws a 404 `Tars.FeatureDisabled` when one of the flags is off (an undeclared one reads as off). */
async function requireFeatures(client: FeatureClient, keys: string[]): Promise<void> {
  for (const key of keys)
    if (!(await client.getBooleanValue(key, false)))
      throw new TarsError('not-found', { code: TarsErrorCodes.FeatureDisabled, detail: `Feature '${key}' is disabled.` })
}

/**
 * Middleware in the `(req, res, next)` shape (Express, NestJS middleware, `node:http`): lets the request go on only
 * while the flags are on. tars-http's error handler answers the 404.
 */
export const requireFeature =
  (client: FeatureClient, ...keys: string[]) =>
  (_req: unknown, _res: unknown, next: (error?: unknown) => void): void =>
    void requireFeatures(client, keys).then(() => next(), next)

/** Fastify: `{ preHandler: featureHook(client, 'finances.import') }` on a route. */
export const featureHook =
  (client: FeatureClient, ...keys: string[]) =>
  async (): Promise<void> =>
    requireFeatures(client, keys)

/** NestJS: `@UseGuards(featureGuard(client, 'finances.import'))` on a controller or a route. */
export const featureGuard = (client: FeatureClient, ...keys: string[]) => ({
  canActivate: async (): Promise<boolean> => {
    await requireFeatures(client, keys)
    return true
  },
})

/** A Fetch API handler (Next.js) that runs only while the flags are on; wrap it in `withTarsHttp`. */
export const withFeature =
  <A extends unknown[]>(handler: (request: Request, ...rest: A) => Response | Promise<Response>, client: FeatureClient, ...keys: string[]) =>
  async (request: Request, ...rest: A): Promise<Response> => {
    await requireFeatures(client, keys)
    return handler(request, ...rest)
  }
