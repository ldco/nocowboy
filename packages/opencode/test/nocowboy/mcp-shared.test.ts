import { afterEach, describe, expect, test } from "bun:test"
import net from "node:net"
import path from "node:path"
import fs from "node:fs/promises"
import fsSync from "node:fs"
import { McpLifecycle } from "../../src/nocowboy/mcp/lifecycle"
import { tmpdir } from "../fixture/fixture"

const envKey = "NOCOWBOY_MCP_DIR"
const original = process.env[envKey]

afterEach(() => {
  if (original === undefined) delete process.env[envKey]
  else process.env[envKey] = original
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close()
        reject(new Error("no TCP address"))
        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

function countProxyProcesses(port: number): number {
  if (process.platform !== "linux") return 1
  let count = 0
  for (const entry of fsSync.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const argv = fsSync.readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean)
      if (argv.some((arg) => arg.endsWith("proxy-standalone.mjs")) && argv.includes(String(port))) count += 1
    } catch {
      // Process exited between readdir and read.
    }
  }
  return count
}

async function initialize(port: number, id: number): Promise<{ pid: number; tools: string[] }> {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "initialize", params: {} }),
  })
  expect(response.status).toBe(200)
  const body = (await response.json()) as { result: { pid: number; tools: string[] } }
  return body.result
}

async function waitForProxy(port: number, id: number) {
  const deadline = Date.now() + 5_000
  let last: unknown
  while (Date.now() < deadline) {
    try {
      return await initialize(port, id)
    } catch (error) {
      last = error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  throw last instanceof Error ? last : new Error("proxy did not start")
}

describe("shared MCP proxy", () => {
  test("one launcher instance serves two sessions", async () => {
    await using tmp = await tmpdir()
    const runtime = path.join(tmp.path, "mcp-runtime")
    process.env[envKey] = runtime

    const fake = path.join(tmp.path, "fake-mcp.mjs")
    await fs.writeFile(
      fake,
      [
        'process.stdin.setEncoding("utf8")',
        'let buf = ""',
        'process.stdin.on("data", (chunk) => {',
        '  buf += chunk',
        '  let index',
        '  while ((index = buf.indexOf("\\n")) >= 0) {',
        '    const line = buf.slice(0, index)',
        '    buf = buf.slice(index + 1)',
        '    if (!line.trim()) continue',
        '    const message = JSON.parse(line)',
        '    if (message.id === undefined) continue',
        '    process.stdout.write(JSON.stringify({',
        '      jsonrpc: "2.0",',
        '      id: message.id,',
        '      result: { pid: process.pid, tools: ["shared"] },',
        '    }) + "\\n")',
        '  }',
        '})',
        "",
      ].join("\n"),
    )

    const port = await freePort()
    const command = `"${process.execPath}" "${fake}"`
    const name = "shared-test"

    try {
      // "Session 1" starts the proxy.
      const first = await McpLifecycle.startOne(name, command, port)
      expect(first.running).toBe(true)
      expect(first.pid).toBeGreaterThan(0)

      // "Session 2" asks for the same MCP server; it must reuse the process.
      const second = await McpLifecycle.startOne(name, command, port)
      expect(second.pid).toBe(first.pid)
      expect(second.port).toBe(first.port)
      expect(second.url).toBe(first.url)

      const left = await waitForProxy(port, 1)
      const right = await initialize(port, 2)
      expect(left.pid).toBe(right.pid)
      expect(left.tools).toEqual(["shared"])
      expect(countProxyProcesses(port)).toBe(1)

      const status = await McpLifecycle.status(name)
      expect(status.running).toBe(true)
      expect(status.pid).toBe(first.pid)
    } finally {
      await McpLifecycle.stopOne(name).catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }, 20_000)
})
