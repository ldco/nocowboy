import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

// mcp-minimize: the default surface is one process. Every enabled server in the
// shipped config costs a proxy, a port and a failure mode at cold start, so the
// list is a contract, not a suggestion.
const root = path.resolve(import.meta.dir, "../../../../..")
const shippedConfig = path.join(root, "packaging/config/nocowboy.json")
const shippedServers = path.join(root, "packaging/mcp-servers")

// Removed from the config and from packaging/mcp-servers.
const RETIRED = [
  "ralph",
  "puppetmaster",
  "score-engine",
  "ncp-validator",
  "plugin-registry",
  "constitution",
  "contract-guard",
  "hooks",
] as const

const COMMUNITY = ["context7", "sqlite", "puppeteer"] as const

describe("shipped default config — MCP surface", () => {
  test("enables exactly one server: nutausik", async () => {
    const config = (await Bun.file(shippedConfig).json()) as {
      mcp: Record<string, { enabled?: boolean }>
    }
    const enabled = Object.entries(config.mcp)
      .filter(([, server]) => server.enabled !== false)
      .map(([name]) => name)
    expect(enabled).toEqual(["nutausik"])
  })

  test("community servers are declared but disabled until started on demand", async () => {
    const config = (await Bun.file(shippedConfig).json()) as {
      mcp: Record<string, { enabled?: boolean; vendor?: string }>
    }
    for (const name of COMMUNITY) {
      expect(config.mcp[name], `${name} must stay declared for on-demand start`).toBeDefined()
      expect(config.mcp[name]?.vendor).toBe("community")
      expect(config.mcp[name]?.enabled).toBe(false)
    }
  })

  test("git is not an MCP server: the native Git service covers it", async () => {
    const config = (await Bun.file(shippedConfig).json()) as { mcp: Record<string, unknown> }
    expect(config.mcp.git).toBeUndefined()
  })

  test("retired first-party servers are absent from the config", async () => {
    const config = (await Bun.file(shippedConfig).json()) as { mcp: Record<string, unknown> }
    for (const name of RETIRED) expect(config.mcp[name], `${name} is retired`).toBeUndefined()
  })
})

describe("retired first-party servers — packaging and launch tables", () => {
  test("no package remains under packaging/mcp-servers", () => {
    for (const name of RETIRED) {
      expect(fs.existsSync(path.join(shippedServers, name, "package.json")), `${name} still ships`).toBe(false)
    }
  })

  test("launcher and port tables no longer mention retired names", async () => {
    const files = [
      path.join(root, "packages/opencode/src/nocowboy/mcp/launcher.ts"),
      path.join(root, "packages/opencode/src/nocowboy/mcp/ports.ts"),
    ]
    for (const file of files) {
      const source = await Bun.file(file).text()
      for (const name of [...RETIRED, "git"]) {
        expect(source, `${path.basename(file)} mentions ${name}`).not.toContain(name)
      }
    }
  })
})
