import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import ts from 'typescript'
import { expect } from 'vitest'

type Attributes = { key: string; value: { stringValue?: string } }[]
export interface ExportedSpan { name: string; kind: number; traceId: string; attributes?: Attributes }
export interface ExportedLog { body?: { stringValue?: string }; traceId?: string; attributes?: Attributes }

const attribute = (attributes: Attributes | undefined, key: string) => attributes?.find((a) => a.key === key)?.value.stringValue

/**
 * Runs `script` (an ES module) in a new Node started with `--import @leonardopottmayer/tars-observability/register`,
 * as production would, from `cwd` (an example's folder), and collects what it exports over OTLP (HTTP/JSON). Vitest
 * can't be used for this: its module loader bypasses the instrumentation hooks. The example's `src/app.ts` is
 * transpiled to `.observe/app.mjs` for the script to import (Node can't run decorators from TypeScript). The process
 * must end by itself; the register flushes before exit.
 */
export async function observe(cwd: string, instrumentations: string, script: string) {
  const { outputText } = ts.transpileModule(readFileSync(join(cwd, 'src/app.ts'), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2023,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
    },
  })
  mkdirSync(join(cwd, '.observe'), { recursive: true })
  writeFileSync(join(cwd, '.observe/app.mjs'), outputText)

  const spans: ExportedSpan[] = []
  const logs: ExportedLog[] = []
  const collector = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const data = JSON.parse(body)
      for (const r of data.resourceSpans ?? []) for (const s of r.scopeSpans) spans.push(...s.spans)
      for (const r of data.resourceLogs ?? []) for (const s of r.scopeLogs) logs.push(...s.logRecords)
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    })
  }).listen(0)
  await new Promise((r) => collector.once('listening', r))
  try {
    const child = spawn(
      process.execPath,
      ['--import', '@leonardopottmayer/tars-observability/register', '--input-type=module', '-e', script],
      {
        cwd,
        env: {
          ...process.env,
          OTEL_SERVICE_NAME: 'tars-example',
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://localhost:${(collector.address() as AddressInfo).port}`,
          OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
          OTEL_METRICS_EXPORTER: 'none',
          TARS__OBSERVABILITY__INSTRUMENTATIONS: instrumentations,
        },
      },
    )
    let output = ''
    child.stdout.on('data', (d) => (output += d))
    child.stderr.on('data', (d) => (output += d))
    const code = await new Promise((r) => child.once('exit', r))
    if (code !== 0) throw new Error(`exited with ${code}:\n${output}`)
    return { spans, logs, output }
  } finally {
    collector.close()
  }
}

/**
 * What every instrumented example shows for a request sent with `X-Correlation-ID: <correlationId>`: the HTTP server
 * span carries the correlation id, and the handler's "said hello" log reaches OTLP with it and the same trace id.
 */
export function expectCorrelated({ spans, logs }: { spans: ExportedSpan[]; logs: ExportedLog[] }, correlationId: string) {
  const server = spans.find((s) => s.kind === 2) // SPAN_KIND_SERVER
  expect(server, `no server span in ${JSON.stringify(spans.map((s) => s.name))}`).toBeDefined()
  expect(attribute(server!.attributes, 'tars.correlation_id')).toBe(correlationId)

  const log = logs.find((l) => l.body?.stringValue === 'said hello')
  expect(log, `no "said hello" log in ${JSON.stringify(logs)}`).toBeDefined()
  expect(attribute(log!.attributes, 'tars.correlation_id')).toBe(correlationId)
  expect(log!.traceId).toBe(server!.traceId)
}

/** A script line: one request to `/hello` on `port` with the given correlation id. */
export const helloRequest = (port: string, correlationId: string) =>
  `await fetch('http://localhost:' + ${port} + '/hello', { headers: { 'X-Correlation-ID': '${correlationId}' } })`
