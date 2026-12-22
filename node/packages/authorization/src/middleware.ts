import type { Authorization } from './options.js'

/**
 * Middleware in the `(req, res, next)` shape (Express, NestJS middleware, `node:http`): lets the request go on only
 * with the permissions. Mount it after `tarsUser`; tars-http's error handler answers the refusal.
 */
export const requirePermission =
  (authz: Authorization, ...permissions: string[]) =>
  (_req: unknown, _res: unknown, next: (error?: unknown) => void): void =>
    void authz.authorize(permissions).then(() => next(), next)

/** Fastify: `{ preHandler: permissionHook(authz, 'finances.cards.delete') }` on a route. */
export const permissionHook =
  (authz: Authorization, ...permissions: string[]) =>
  async (): Promise<void> =>
    authz.authorize(permissions)

/** NestJS: `@UseGuards(permissionGuard(authz, 'finances.cards.delete'))` on a controller or a route. */
export const permissionGuard = (authz: Authorization, ...permissions: string[]) => ({
  canActivate: async (): Promise<boolean> => {
    await authz.authorize(permissions)
    return true
  },
})

/** A Fetch API handler (Next.js) that runs only with the permissions; wrap it in `withTarsHttp` and `withTarsUser`. */
export const withPermission =
  <A extends unknown[]>(handler: (request: Request, ...rest: A) => Response | Promise<Response>, authz: Authorization, ...permissions: string[]) =>
  async (request: Request, ...rest: A): Promise<Response> => {
    await authz.authorize(permissions)
    return handler(request, ...rest)
  }
