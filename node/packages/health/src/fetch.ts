import type { Health } from './index.js'

/** A Fetch API handler (a Next.js route handler): `export const GET = healthHandler(engine, 'ready')` in app/health/ready/route.ts. */
export const healthHandler =
  (engine: Health, probe: 'live' | 'ready') =>
  async (): Promise<Response> => {
    const { status, headers, body } = await engine[probe]()
    return new Response(body, { status, headers })
  }
