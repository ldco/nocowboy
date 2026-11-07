import { describe, expect, test } from "bun:test"
import { auditSources, parseAuditSource } from "@/nocowboy/mcp/audit"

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

describe("static MCP audit", () => {
  test("a clean config passes: enabled first-party ok, disabled community on demand", async () => {
    const report = await auditSources([{ source: "/project/nocowboy.json", text: doc({ nutausik, context7: community }) }], {
      packageInstalled: installed,
      fileExists: everythingExists,
    })

    expect(report.ok).toBe(true)
    expect(report.findings).toEqual([])
    expect(report.servers.map((server) => [server.name, server.status])).toEqual([
      ["nutausik", "ok"],
      ["context7", "disabled"],
    ])
    expect(report.servers[1]?.reason).toContain("on demand")
  })

  test("a local launch path that does not exist is an error, enabled or not", async () => {
    const report = await auditSources(
      [
        {
          source: "/project/nocowboy.jsonc",
          text: doc({
            dead: { type: "local", command: ["bun", "/gone/mcp/dist/index.js"], enabled: false },
          }),
        },
      ],
      { fileExists: (file) => file !== "/gone/mcp/dist/index.js", packageInstalled: installed },
    )

    expect(report.ok).toBe(false)
    expect(report.findings).toHaveLength(1)
    expect(report.findings[0]).toMatchObject({ server: "dead", kind: "missing-launch-path", severity: "error" })
    expect(report.servers[0]?.status).toBe("invalid")
    expect(report.servers[0]?.reason).toContain("/gone/mcp/dist/index.js")
  })

  test("a retired server name is a finding even with a valid launch path", async () => {
    const report = await auditSources(
      [
        {
          source: "/home/user/.nocowboy/mcp/launch.json",
          shape: "launch",
          text: JSON.stringify({ puppetmaster: { command: "bun /tmp/ok.js" } }),
        },
      ],
      { packageInstalled: installed, fileExists: everythingExists },
    )

    expect(report.ok).toBe(false)
    expect(report.findings[0]?.kind).toBe("retired")
    expect(report.servers[0]?.status).toBe("retired")
  })

  test("an enabled first-party server with no installed package is a finding", async () => {
    const report = await auditSources(
      [
        {
          source: "/project/nocowboy.json",
          text: doc({ ghost: { type: "remote", vendor: "nocowboy", url: "http://127.0.0.1:9299/mcp", enabled: true } }),
        },
      ],
      { packageInstalled: async () => false, fileExists: everythingExists },
    )

    expect(report.ok).toBe(false)
    expect(report.findings[0]).toMatchObject({ server: "ghost", kind: "missing-package" })
  })

  test("two declarations with the same launch target are duplicates", async () => {
    const report = await auditSources(
      [
        {
          source: "/project/nocowboy.json",
          text: doc({
            one: { type: "remote", vendor: "community", url: "http://127.0.0.1:9201/mcp", enabled: false },
            two: { type: "remote", vendor: "community", url: "http://127.0.0.1:9201/mcp", enabled: false },
          }),
        },
      ],
      { packageInstalled: installed, fileExists: everythingExists },
    )

    expect(report.findings.filter((item) => item.kind === "duplicate")).toHaveLength(2)
    expect(report.servers.every((server) => server.status === "invalid")).toBe(true)
  })

  test("an unparseable url is an invalid-url finding", async () => {
    const report = await auditSources(
      [{ source: "/project/nocowboy.json", text: doc({ broken: { type: "remote", url: "not a url" } }) }],
      { packageInstalled: installed, fileExists: everythingExists },
    )

    expect(report.findings[0]?.kind).toBe("invalid-url")
  })

  test("an unparseable config is a finding instead of a crash", async () => {
    const report = await auditSources(
      [{ source: "/project/nocowboy.json", text: `{ "mcp": ` }],
      { packageInstalled: installed, fileExists: everythingExists },
    )

    expect(report.ok).toBe(false)
    expect(report.findings).toEqual([
      expect.objectContaining({ server: "", kind: "invalid-config", severity: "error" }),
    ])
    expect(report.servers).toEqual([])
  })

  test("JSONC comments are accepted", () => {
    const parsed = parseAuditSource({
      source: "/project/nocowboy.jsonc",
      text: `{
        // project config
        "mcp": {
          "nutausik": { "type": "remote", "url": "http://127.0.0.1:9210/mcp", },
        },
      }`,
    })
    expect(parsed.error).toBeUndefined()
    expect(Object.keys(parsed.servers ?? {})).toEqual(["nutausik"])
  })
})
