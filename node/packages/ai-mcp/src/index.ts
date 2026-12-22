import type { Authorization } from '@leonardopottmayer/tars-authorization'
import { problemFor, TarsError } from '@leonardopottmayer/tars-core'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'

type Handler = (request: { params?: { name?: string } }, extra: unknown) => Promise<unknown>

/**
 * Applies tars-authorization to the tools of an MCP server: `tools/list` leaves out every tool the current user may not
 * use (feature flags first, then permissions), so the agent spends no context on it, and `tools/call` of one answers
 * `Unknown tool`, as for a tool that does not exist. Call it after registering the tools; a tool without permissions
 * here is always listed. The user is tars-user-context's: run the transport's `handleRequest` after `tarsUser`.
 *
 * It is a convenience for the agent, not the only guard: what a tool calls still checks its own permissions.
 */
export function mcpPermissions(server: McpServer, authz: Authorization, permissions: Readonly<Record<string, readonly string[]>>): void {
  // ponytail: the SDK has no per-request tool filter, so this wraps the handlers McpServer installed, through private
  // fields; the tests pin them, and an SDK that moves them fails here, at startup.
  const internals = server as unknown as { _registeredTools?: Record<string, unknown>; server: { _requestHandlers?: Map<string, Handler> } }
  const handlers = internals.server._requestHandlers
  const list = handlers?.get('tools/list')
  const call = handlers?.get('tools/call')

  if (!handlers || !list || !call || !internals._registeredTools)
    throw new Error('mcpPermissions: register the tools first (or this MCP SDK version is not supported).')

  // A typo would leave the real tool unguarded.
  for (const name of Object.keys(permissions))
    if (!Object.hasOwn(internals._registeredTools, name)) throw new Error(`mcpPermissions: no tool named '${name}' is registered.`)

  const allowed = async (name: string): Promise<boolean> => {
    const required = Object.hasOwn(permissions, name) ? permissions[name]! : []
    if (!required.length) return true

    try {
      await authz.authorize(required)
      return true
    } catch (error) {
      if (error instanceof TarsError && (error.status === 403 || error.status === 404)) return false
      throw error
    }
  }

  handlers.set('tools/list', async (request, extra) => {
    const result = (await list(request, extra)) as { tools: { name: string }[] }
    const keep = await Promise.all(result.tools.map((tool) => allowed(tool.name)))
    return { ...result, tools: result.tools.filter((_, i) => keep[i]) }
  })

  handlers.set('tools/call', async (request, extra) => {
    const name = request.params?.name ?? ''
    if (!(await allowed(name))) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: '${name}'`)
    return call(request, extra)
  })
}

/**
 * Wraps a tool handler so a `TarsError` it throws comes back as a tool error the agent can read and act on:
 * `isError: true` and `code: detail` (plus each field error). Anything else is thrown on, for the SDK to answer.
 */
export function toolErrors<A extends unknown[], R extends CallToolResult>(handler: (...args: A) => R | Promise<R>): (...args: A) => Promise<R | CallToolResult> {
  return async (...args) => {
    try {
      return await handler(...args)
    } catch (error) {
      if (!(error instanceof TarsError)) throw error
      const problem = problemFor(error)
      const fields = (problem.errors ?? []).map((e) => `${e.pointer}: ${e.detail}`)
      return { content: [{ type: 'text', text: [`${problem.code}: ${problem.detail}`, ...fields].join('; ') }], isError: true }
    }
  }
}
