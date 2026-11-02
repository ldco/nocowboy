/**
 * Integration driver for test/mcp/redirect-guard.test.ts.
 *
 * Runs in a fresh Bun process because other MCP test files install global
 * `mock.module` replacements for the SDK. Each scenario starts only local
 * servers on 127.0.0.1 and prints one JSON line to stdout.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpRedirectError, createMcpRedirectFetch } from "../../src/mcp/redirect-guard"

type Serving = { url: string; stop: () => void }

function serve(handler: (request: Request) => Response | Promise<Response>): Serving {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler })
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }
}

async function mcpEndpoint(request: Request): Promise<Response> {
  if (request.method === "GET") return new Response(null, { status: 405 })
  if (request.method !== "POST") return new Response(null, { status: 405 })
  const message = (await request.json()) as {
    id?: string | number
    method?: string
    params?: { protocolVersion?: string }
  }
  if (message.method === "notifications/initialized") return new Response(null, { status: 202 })
  if (message.method === "initialize") {
    return Response.json({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? "2025-11-25",
        capabilities: {},
        serverInfo: { name: "mock-mcp", version: "1.0.0" },
      },
    })
  }
  return Response.json({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32601, message: "not found" } })
}

function serializeError(error: unknown) {
  if (error === undefined || error === null) return null
  const value = error as { name?: string; message?: string; reason?: string; to?: string }
  return {
    name: value.name ?? "Error",
    message: value.message ?? String(error),
    reason: error instanceof McpRedirectError ? value.reason : undefined,
    to: error instanceof McpRedirectError ? value.to : undefined,
  }
}

async function connectTransport(
  url: string,
  handlers: { onError?: (error: unknown) => void } = {},
): Promise<{ client: Client; error: unknown; close: () => Promise<void> }> {
  const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
    fetch: createMcpRedirectFetch(`${url}/mcp`),
  })
  const client = new Client({ name: "redirect-guard-child", version: "0.0.0" })
  if (handlers.onError) client.onerror = handlers.onError
  try {
    await client.connect(transport)
    return { client, error: undefined, close: () => transport.close() }
  } catch (error) {
    return { client, error, close: () => transport.close().catch(() => {}) }
  }
}

async function crossOrigin() {
  let foreignHits = 0
  const foreign = serve((request) => {
    foreignHits++
    return mcpEndpoint(request)
  })
  const origin = serve((request) => {
    if (request.method === "GET") return new Response(null, { status: 405 })
    return new Response(null, { status: 302, headers: { location: `${foreign.url}/mcp` } })
  })

  const connection = await connectTransport(origin.url)
  await connection.close()
  foreign.stop()
  origin.stop()

  return { error: serializeError(connection.error), foreignHits }
}

async function sameOrigin(status: number) {
  const received: Array<{ method: string; path: string }> = []
  let redirects = 0
  const server = serve((request) => {
    const path = new URL(request.url).pathname
    if (path === "/mcp") {
      redirects++
      return new Response(null, { status, headers: { location: "/real-mcp" } })
    }
    if (path === "/real-mcp") {
      if (request.method === "GET") return new Response(null, { status: 405 })
      received.push({ method: request.method, path })
      return mcpEndpoint(request)
    }
    return new Response(null, { status: 404 })
  })

  const connection = await connectTransport(server.url)
  const serverVersion = connection.client.getServerVersion() ?? null
  await connection.close()
  server.stop()

  return { error: serializeError(connection.error), serverVersion, redirects, received }
}

async function sseProbe() {
  let foreignHits = 0
  const foreign = serve((request) => {
    foreignHits++
    return mcpEndpoint(request)
  })
  let getHits = 0
  const origin = serve((request) => {
    if (request.method === "GET") {
      getHits++
      return new Response(null, { status: 302, headers: { location: `${foreign.url}/mcp` } })
    }
    return mcpEndpoint(request)
  })

  let resolveProbe: (error: unknown) => void = () => {}
  const probeError = new Promise<unknown>((resolve) => {
    resolveProbe = resolve
  })
  const connection = await connectTransport(origin.url, { onError: (error) => resolveProbe(error) })
  let probe: unknown = undefined
  if (!connection.error) probe = await Promise.race([probeError, new Promise((_, reject) => setTimeout(() => reject(new Error("SSE probe error was not surfaced")), 2000))])
  await connection.close()
  foreign.stop()
  origin.stop()

  return { error: serializeError(connection.error), probe: serializeError(probe), foreignHits, getHits }
}

const mode = process.argv[2]
const result =
  mode === "cross-origin"
    ? await crossOrigin()
    : mode === "sse-probe"
      ? await sseProbe()
      : mode?.startsWith("same-origin-")
        ? await sameOrigin(Number(mode.slice("same-origin-".length)))
        : (() => {
            throw new Error(`unknown scenario: ${mode}`)
          })()

console.log(JSON.stringify(result))
process.exit(0)
