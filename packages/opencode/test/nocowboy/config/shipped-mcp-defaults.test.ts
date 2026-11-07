import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { auditSources } from "@/nocowboy/mcp/audit"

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

/**
 * Is this path part of the shipped tree? `packaging/mcp-servers` is ignored, so
 * a local build artifact must not be mistaken for a re-added package. When git
 * is unavailable the test falls back to the filesystem and stays conservative.
 */
function tracked(file: string): boolean {
  const relative = path.relative(root, file)
  const probe = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, encoding: "utf8" })
  if (probe.status !== 0) return fs.existsSync(file)
  const lookup = spawnSync("git", ["ls-files", "--error-unmatch", relative], { cwd: root, encoding: "utf8" })
  return lookup.status === 0
}

describe("retired first-party servers — packaging and launch tables", () => {
  test("no package remains under packaging/mcp-servers", () => {
    for (const name of RETIRED) {
      const file = path.join(shippedServers, name, "package.json")
      // Ignored local artifacts are not shipped; only a tracked package fails.
      expect(tracked(file), `${name} still ships`).toBe(false)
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

describe("MCP hygiene audit on the shipped surfaces", () => {
  test("installer config and source-checkout config produce no findings", async () => {
    const files = [shippedConfig, path.join(root, "packages/opencode/nocowboy.jsonc")]
    const sources = await Promise.all(
      files.map(async (file) => ({ source: file, text: await Bun.file(file).text(), shape: "config" as const })),
    )
    const report = await auditSources(sources, {
      fileExists: (file) => fs.existsSync(file),
      packageInstalled: async (name) => name === "nutausik",
    })
    expect(report.findings).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.servers.length).toBeGreaterThan(0)
  })

  test("packaging/mcp-servers is empty: no retired shell survives its package", () => {
    const entries = fs.existsSync(shippedServers) ? fs.readdirSync(shippedServers) : []
    expect(entries).toEqual([])
  })
})
