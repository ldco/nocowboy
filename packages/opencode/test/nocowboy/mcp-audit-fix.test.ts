import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  auditSources,
  checkStartup,
  formatReport,
  parseAuditSource,
  planRemovals,
  removeServerDeclarations,
  runMcpAudit,
  type McpAuditReport,
} from "@/nocowboy/mcp/audit"

const installed = async (name: string) => name === "nutausik"
const everythingExists = () => true

function doc(servers: Record<string, unknown>): string {
  return JSON.stringify({ mcp: servers }, null, 2)
}

const nutausik = {
  type: "remote",
  vendor: "nocowboy",
  url: "http://127.0.0.1:9210/mcp",
  enabled: true,
}
const community = {
  type: "remote",
  vendor: "community",
  url: "http://127.0.0.1:9201/mcp",
  enabled: false,
}

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nocowboy-mcp-audit-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe("start check", () => {
  const base = async (): Promise<McpAuditReport> =>
    auditSources([{ source: "/project/nocowboy.json", text: doc({ nutausik, context7: community }) }], {
      packageInstalled: installed,
      fileExists: everythingExists,
    })

  test("an enabled server that fails to start is a finding, not a silent disable", async () => {
    const report = await checkStartup(await base(), async () => ({ ok: false, reason: "connection refused" }))

    expect(report.ok).toBe(false)
    expect(report.findings).toEqual([
      expect.objectContaining({ server: "nutausik", kind: "not-starting", severity: "error", reason: "connection refused" }),
    ])
    expect(report.servers[0]).toMatchObject({ name: "nutausik", status: "not-started", reason: "connection refused" })
    expect(report.servers[0]?.status).not.toBe("disabled")
  })

  test("disabled servers are never started", async () => {
    const probed: string[] = []
    await checkStartup(await base(), async (server) => {
      probed.push(server.name)
      return { ok: true, reason: "handshake ok" }
    })
    expect(probed).toEqual(["nutausik"])
  })

  test("a successful handshake keeps the server ok", async () => {
    const report = await checkStartup(await base(), async () => ({ ok: true, reason: "handshake ok" }))
    expect(report.ok).toBe(true)
    expect(report.servers[0]).toMatchObject({ status: "ok", reason: "handshake ok" })
  })
})

describe("report and fix", () => {
  test("the report lists every server with status and reason", async () => {
    const report = await auditSources(
      [
        {
          source: "/project/nocowboy.json",
          text: doc({
            nutausik,
            context7: community,
            dead: { type: "local", command: ["bun", "/gone/index.js"] },
          }),
        },
      ],
      { packageInstalled: installed, fileExists: (file) => file !== "/gone/index.js" },
    )

    const text = formatReport(report)
    expect(text).toContain("nutausik [ok]")
    expect(text).toContain("context7 [disabled]")
    expect(text).toContain("dead [invalid]")
    expect(text).toContain("launch path does not exist")
    expect(text).toContain("FAILED")
  })

  test("planRemovals selects retired and missing-launch-path declarations only", async () => {
    const report = await auditSources(
      [
        {
          source: "/project/nocowboy.json",
          text: doc({
            puppetmaster: { type: "local", command: ["bun", "/gone/index.js"] },
            dead: { type: "local", command: ["bun", "/gone/other.js"] },
            context7: community,
          }),
        },
      ],
      { packageInstalled: installed, fileExists: (file) => !file.startsWith("/gone/") },
    )

    expect(planRemovals(report).map((item) => item.name).sort()).toEqual(["dead", "puppetmaster"])
  })

  test("removeServerDeclarations preserves the rest of the JSONC document", () => {
    const text = `{
  // keep this comment
  "mcp": {
    "keep": { "type": "remote", "url": "http://127.0.0.1:9210/mcp" },
    "dead": { "type": "local", "command": ["bun", "/gone/index.js"] }
  },
  "lsp": true
}`
    const output = removeServerDeclarations(text, "/project/nocowboy.jsonc", ["dead"])
    expect(output).not.toContain('"dead"')
    expect(output).toContain("// keep this comment")
    expect(output).toContain('"keep"')
    const parsed = parseAuditSource({ source: "/project/nocowboy.jsonc", text: output })
    expect(parsed.error).toBeUndefined()
    expect(Object.keys(parsed.servers ?? {})).toEqual(["keep"])
  })

  test("runMcpAudit --fix removes dead declarations and writes a backup", async () => {
    const root = tempDir()
    const config = path.join(root, "nocowboy.jsonc")
    fs.writeFileSync(
      config,
      `{
  "mcp": {
    "puppetmaster": { "type": "local", "command": ["bun", "/gone/puppetmaster/dist/index.js"] },
    "nutausik": { "type": "remote", "vendor": "nocowboy", "url": "http://127.0.0.1:9210/mcp", "enabled": true }
  }
}`,
    )

    const result = await runMcpAudit({
      root,
      fix: true,
      packageInstalled: installed,
      fileExists: (file) => !file.includes("/gone/"),
    })

    expect(result.removed.map((item) => item.name)).toEqual(["puppetmaster"])
    expect(result.report.ok).toBe(true)
    expect(result.backups).toHaveLength(1)
    expect(fs.existsSync(result.backups[0]!)).toBe(true)

    const text = fs.readFileSync(config, "utf-8")
    expect(text).not.toContain("puppetmaster")
    expect(text).toContain("nutausik")
    expect(parseAuditSource({ source: config, text }).error).toBeUndefined()
  })

  test("runMcpAudit --fix prunes a dead launch.json entry", async () => {
    const root = tempDir()
    const launch = path.join(root, "launch.json")
    fs.writeFileSync(
      launch,
      JSON.stringify({ dead: { command: "bun /gone/index.js" }, alive: { command: "npx context7" } }, null, 2),
    )

    const result = await runMcpAudit({
      root,
      configs: [launch],
      includeProject: false,
      fix: true,
      packageInstalled: installed,
      fileExists: (file) => !file.startsWith("/gone/"),
    })

    expect(result.removed.map((item) => item.name)).toEqual(["dead"])
    expect(result.report.ok).toBe(true)
    const map = JSON.parse(fs.readFileSync(launch, "utf-8")) as Record<string, unknown>
    expect(Object.keys(map)).toEqual(["alive"])
  })
})
