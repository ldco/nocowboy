import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import { McpRedirectError, createMcpRedirectFetch, isSameMcpOrigin } from "../../src/mcp/redirect-guard"

const servers: Array<{ stop: (force?: boolean) => void }> = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

function serve(handler: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler })
  servers.push(server)
  return { url: `http://127.0.0.1:${server.port}` }
}

/**
 * The SDK-client scenarios run in a fresh process: sibling MCP test files mock
 * the SDK package specifiers with `mock.module`, and Bun applies those mocks
 * process-wide. The child uses only local 127.0.0.1 servers.
 */
function runScenario(mode: string) {
  const child = path.join(import.meta.dir, "redirect-guard-child.ts")
  const proc = Bun.spawnSync({ cmd: [process.execPath, child, mode], stdout: "pipe", stderr: "pipe" })
  const stdout = proc.stdout.toString().trim()
  if (proc.exitCode !== 0) {
    throw new Error(`scenario ${mode} failed (exit ${proc.exitCode}):\n${proc.stderr.toString()}\n${stdout}`)
  }
  return JSON.parse(stdout.split("\n").at(-1) ?? "{}") as {
    error: { name: string; message: string; reason?: string; to?: string } | null
    probe?: { name: string; message: string; reason?: string; to?: string } | null
    foreignHits?: number
    getHits?: number
    redirects?: number
    received?: Array<{ method: string; path: string }>
    serverVersion?: { name: string; version: string } | null
  }
}

describe("isSameMcpOrigin", () => {
  const cases: Array<[string, string, boolean]> = [
    // Same origin (path changes are irrelevant).
    ["https://mcp.example.com/a", "https://mcp.example.com/b/c", true],
    ["https://mcp.example.com:443/a", "https://mcp.example.com/b", true],
    ["http://mcp.example.com/a", "http://mcp.example.com:80/b", true],
    ["http://mcp.example.com:8443/a", "https://mcp.example.com:8443/b", true],
    ["http://mcp.example.com/a", "https://mcp.example.com/b", true],
    // Different origin.
    ["https://mcp.example.com/a", "https://evil.example.com/a", false],
    ["https://mcp.example.com/a", "https://sub.mcp.example.com/a", false],
    ["https://mcp.example.com/a", "https://mcp.example.com:8443/a", false],
    ["https://mcp.example.com/a", "http://mcp.example.com/a", false],
    ["http://mcp.example.com:8443/a", "https://mcp.example.com/a", false],
    ["http://mcp.example.com/a", "ftp://mcp.example.com/b", false],
  ]

  for (const [from, to, expected] of cases) {
    test(`${from} -> ${to} is ${expected ? "allowed" : "refused"}`, () => {
      expect(isSameMcpOrigin(new URL(from), new URL(to))).toBe(expected)
    })
  }
})

describe("createMcpRedirectFetch", () => {
  test("refuses a cross-origin redirect before contacting the target", async () => {
    let foreignHits = 0
    const foreign = serve((request) => {
      foreignHits++
      return new Response("should not be reached")
    })
    const origin = serve(
      () => new Response(null, { status: 302, headers: { location: `${foreign.url}/mcp` } }),
    )

    const error = await createMcpRedirectFetch(`${origin.url}/mcp`)(`${origin.url}/mcp`).catch((e) => e)

    expect(error).toBeInstanceOf(McpRedirectError)
    expect((error as McpRedirectError).reason).toBe("cross-origin")
    expect((error as McpRedirectError).to).toBe(`${foreign.url}/mcp`)
    expect((error as McpRedirectError).message).toContain(`${foreign.url}/mcp`)
    expect((error as McpRedirectError).message).toContain("Update the MCP server URL in your config")
    expect(foreignHits).toBe(0)
  })

  test("re-issues a same-origin 302 as POST with the original headers and body", async () => {
    const received: Array<{ method: string; path: string; body: string; authorization: string | null }> = []
    const server = serve(async (request) => {
      const path = new URL(request.url).pathname
      if (path === "/mcp") {
        return new Response(null, { status: 302, headers: { location: "/real-mcp" } })
      }
      received.push({
        method: request.method,
        path,
        body: await request.text(),
        authorization: request.headers.get("authorization"),
      })
      return new Response("ok")
    })

    const response = await createMcpRedirectFetch(`${server.url}/mcp`)(`${server.url}/mcp`, {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: '{"jsonrpc":"2.0","id":1,"method":"initialize"}',
    })

    expect(response.status).toBe(200)
    expect(received).toEqual([
      {
        method: "POST",
        path: "/real-mcp",
        body: '{"jsonrpc":"2.0","id":1,"method":"initialize"}',
        authorization: "Bearer test-token",
      },
    ])
  })

  test("refuses https -> http even when the path is preserved", async () => {
    const fake = async () => new Response(null, { status: 302, headers: { location: "http://mcp.example.com/mcp" } })
    const guarded = createMcpRedirectFetch("https://mcp.example.com/mcp", fake)

    const error = await guarded("https://mcp.example.com/mcp", { method: "GET" }).catch((e) => e)
    expect(error).toBeInstanceOf(McpRedirectError)
    expect((error as McpRedirectError).message).toContain("http://mcp.example.com/mcp")
  })
})

describe("remote MCP connection scenarios (real SDK transport)", () => {
  test("a cross-origin redirect refuses the connection and names the final URL", () => {
    const result = runScenario("cross-origin")

    expect(result.error?.name).toBe("McpRedirectError")
    expect(result.error?.reason).toBe("cross-origin")
    expect(result.error?.to).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    expect(result.error?.message).toContain(result.error?.to ?? "missing final URL")
    expect(result.foreignHits).toBe(0)
  })

  for (const status of [301, 302, 303] as const) {
    test(`a same-origin ${status} redirect connects and keeps POST`, () => {
      const result = runScenario(`same-origin-${status}`)

      expect(result.error).toBeNull()
      expect(result.serverVersion).toEqual({ name: "mock-mcp", version: "1.0.0" })
      expect(result.redirects).toBeGreaterThanOrEqual(2) // SSE probe + initialize POST
      expect(result.received?.length).toBeGreaterThanOrEqual(1)
      for (const hit of result.received ?? []) {
        expect(hit).toEqual({ method: "POST", path: "/real-mcp" })
      }
    })
  }

  test("the SSE probe refuses a cross-origin redirect without contacting the foreign origin", () => {
    const result = runScenario("sse-probe")

    expect(result.error).toBeNull() // initialize POST is same-origin and succeeds
    expect(result.probe?.name).toBe("McpRedirectError")
    expect(result.probe?.reason).toBe("cross-origin")
    expect(result.probe?.message).toContain(result.probe?.to ?? "missing final URL")
    expect(result.getHits).toBe(1)
    expect(result.foreignHits).toBe(0)
  })
})
