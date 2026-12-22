import type { WebhookReceiver } from './index.js'

/**
 * Receives webhooks from `source` on a Fetch API handler (a Next.js route handler). A duplicate is answered 204; a
 * failed verification is thrown: compose with tars-http's `withTarsHttp` outside it, to answer 401.
 */
export function withWebhook<A extends unknown[]>(
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
  receiver: WebhookReceiver,
  source: string,
) {
  return async (request: Request, ...rest: A): Promise<Response> => {
    const decision = await receiver.begin(source, {
      method: request.method,
      url: request.url,
      headers: [...request.headers],
      body: new Uint8Array(await request.clone().arrayBuffer()),
    })

    if (decision.action === 'duplicate') return new Response(null, { status: 204 })

    let response: Response
    try {
      response = await handler(request, ...rest)
    } catch (error) {
      await decision.finish(false)
      throw error
    }

    await decision.finish(response.ok)

    return response
  }
}
