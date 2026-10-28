import { describe, expect, test } from "bun:test"
import path from "node:path"

// The installer copies packaging/config/nocowboy.json verbatim to
// ~/.config/nocowboy/nocowboy.json for a fresh account, so a duplicate port
// here is a duplicate port on every new install: two proxies bind the same
// loopback address and one server silently disappears.
const shippedConfig = path.resolve(import.meta.dir, "../../../../../packaging/config/nocowboy.json")

describe("shipped default config — MCP ports", () => {
  test("every remote MCP server has a unique loopback port", async () => {
    const config = (await Bun.file(shippedConfig).json()) as {
      mcp: Record<string, { type?: string; url?: string }>
    }
    const owners = new Map<string, string>()
    for (const [name, server] of Object.entries(config.mcp)) {
      if (server.type !== "remote" || typeof server.url !== "string") continue
      const port = new URL(server.url).port
      const owner = owners.get(port)
      expect(owner, `${name} reuses port ${port} already owned by ${owner}`).toBeUndefined()
      owners.set(port, name)
    }
    expect(owners.size).toBeGreaterThan(0)
  })

  test("chrome-devtools is opt-in: the shipped config must not start it", async () => {
    const config = (await Bun.file(shippedConfig).json()) as { mcp: Record<string, unknown> }
    expect(config.mcp["chrome-devtools"]).toBeUndefined()
  })
})
