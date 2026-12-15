import { authorization, permissionCatalog } from '@leonardopottmayer/tars-authorization'
import { notFound, validationError } from '@leonardopottmayer/tars-core'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { runWithUser, userFromClaims } from '@leonardopottmayer/tars-user-context'
import { tarsUser } from '@leonardopottmayer/tars-user-context/node'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import express from 'express'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { mcpPermissions, toolErrors } from '../src/index.js'

const authz = authorization({
  catalog: permissionCatalog((p) => p.module('notes').resource('pages').read().delete()),
  store: { grants: async (sub) => ({ roles: [], allow: sub === 'ana' ? ['notes.pages.*'] : ['notes.pages.read'], deny: [] }) },
})

function notesServer() {
  const server = new McpServer({ name: 'notes', version: '1.0.0' })
  server.registerTool('notes_list_pages', { description: 'Lists pages.' }, async () => ({ content: [{ type: 'text', text: '[]' }] }))
  server.registerTool(
    'notes_delete_page',
    { description: 'Deletes a page.', inputSchema: { id: z.string() } },
    toolErrors(async ({ id }) => {
      if (id === 'missing') throw notFound('Notes.PageNotFound', `Page '${id}' does not exist.`)
      if (id === '') throw validationError([{ pointer: '/id', detail: 'Required.' }])
      return { content: [{ type: 'text', text: `deleted ${id}` }] }
    }),
  )
  server.registerTool('ping', { description: 'Pong.' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }))
  mcpPermissions(server, authz, { notes_list_pages: ['notes.pages.read'], notes_delete_page: ['notes.pages.delete'] })
  return server
}

async function connect() {
  const server = notesServer()
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'agent', version: '1.0.0' })
  await client.connect(clientSide)
  return client
}

const as = <T>(sub: string | undefined, work: () => Promise<T>) => (sub ? runWithUser(userFromClaims({ sub }), work) : work())
const names = async (client: Client) => (await client.listTools()).tools.map((t) => t.name)
const text = (result: unknown) => (result as { content: { text: string }[] }).content[0]!.text

describe('mcpPermissions', () => {
  it('lists only the tools the current user may use', async () => {
    const client = await connect()
    expect(await as('ana', () => names(client))).toEqual(['notes_list_pages', 'notes_delete_page', 'ping'])
    expect(await as('bia', () => names(client))).toEqual(['notes_list_pages', 'ping'])
    expect(await as(undefined, () => names(client))).toEqual(['ping'])
  })

  it('answers a refused tool as an unknown one, and runs an allowed one', async () => {
    const client = await connect()
    await expect(as('bia', () => client.callTool({ name: 'notes_delete_page', arguments: { id: 'p1' } }))).rejects.toThrow("Unknown tool: 'notes_delete_page'")
    expect(text(await as('ana', () => client.callTool({ name: 'notes_delete_page', arguments: { id: 'p1' } })))).toBe('deleted p1')
    expect(text(await as(undefined, () => client.callTool({ name: 'ping' })))).toBe('pong')
  })

  it('refuses a permission for a tool that is not registered, and a server with no tools yet', () => {
    const server = new McpServer({ name: 'x', version: '1' })
    expect(() => mcpPermissions(server, authz, {})).toThrow(/register the tools first/)
    server.registerTool('ping', { description: 'Pong.' }, async () => ({ content: [] }))
    expect(() => mcpPermissions(server, authz, { notes_delete_pages: ['notes.pages.delete'] })).toThrow(/no tool named 'notes_delete_pages'/)
  })
})

describe('toolErrors', () => {
  it('turns a TarsError into a tool error the agent reads: code, detail and field errors', async () => {
    const client = await connect()
    const missing = await as('ana', () => client.callTool({ name: 'notes_delete_page', arguments: { id: 'missing' } }))
    expect(missing).toMatchObject({ isError: true })
    expect(text(missing)).toBe("Notes.PageNotFound: Page 'missing' does not exist.")
    const invalid = await as('ana', () => client.callTool({ name: 'notes_delete_page', arguments: { id: '' } }))
    expect(text(invalid)).toMatch(/^Tars\.Validation: .+; \/id: Required\.$/)
  })
})

describe('over Streamable HTTP', () => {
  it('sees the user tarsUser put on the request', async () => {
    const app = express()
    app.use(express.json())
    app.use(tarsUser(async (header) => (header('x-user') ? userFromClaims({ sub: header('x-user')! }) : undefined)))
    // Stateless: a server and a transport per request.
    app.post('/mcp', async (req, res) => {
      const server = notesServer()
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => void transport.close())
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    })
    const http = createServer(app).listen(0)
    await new Promise((r) => http.once('listening', r))
    const url = new URL(`http://localhost:${(http.address() as AddressInfo).port}/mcp`)
    const toolsOf = async (sub: string) => {
      const client = new Client({ name: 'agent', version: '1.0.0' })
      await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { 'x-user': sub } } }))
      try {
        return await names(client)
      } finally {
        await client.close()
      }
    }
    try {
      expect(await toolsOf('ana')).toEqual(['notes_list_pages', 'notes_delete_page', 'ping'])
      expect(await toolsOf('bia')).toEqual(['notes_list_pages', 'ping'])
    } finally {
      http.close()
    }
  })
})
