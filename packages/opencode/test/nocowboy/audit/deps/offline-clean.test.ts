import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runDependencyAudit, hasParsingHoles } from "../../../../src/nocowboy/audit/deps/scan"
import { OFFLINE_ADVISORY_SNAPSHOT, parseAdvisorySnapshot } from "../../../../src/nocowboy/audit/deps/advisories"
import { DEPS_RULE_IDS } from "../../../../src/nocowboy/audit/deps/findings"
import type { SourceFile } from "../../../../src/nocowboy/audit/deps/types"

function fixture(relative: string): SourceFile {
  return {
    path: relative,
    content: readFileSync(join(import.meta.dir, "fixtures", relative), "utf-8"),
  }
}

describe("dependency audit: offline + clean", () => {
  test("a known vulnerable resolved version is found from the offline snapshot", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("vulnerable/package-lock.json")],
      baselinePath: null,
    })
    const cve = report.findings.find((finding) => finding.ruleId === DEPS_RULE_IDS.cve)
    expect(cve).toBeDefined()
    expect(cve?.severity).toBe("error")
    expect(cve?.message).toContain("CVE-2021-23337")
    expect(cve?.evidence).toContain("cve: CVE-2021-23337")
    expect(cve?.evidence).toContain("package: npm/lodash@4.17.20")
    expect(report.advisory.source).toBe("bundled")
    expect(report.advisory.version).toBe("2026.01.1")
  })

  test("a clean lockfile yields zero findings", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("clean/package-lock.json")],
      baselinePath: null,
    })
    expect(report.findings).toEqual([])
    expect(report.unchecked).toEqual([])
    expect(report.dependencies).toHaveLength(3)
    expect(report.sbom.components).toHaveLength(3)
  })

  test("offline is the default and makes no request", async () => {
    let calls = 0
    const stub: typeof fetch = (() => {
      calls += 1
      throw new Error("network must not be reached")
    }) as unknown as typeof fetch
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("clean/package-lock.json")],
      baselinePath: null,
      online: { enabled: false, fetch: stub },
    })
    expect(calls).toBe(0)
    expect(report.findings).toEqual([])
  })

  test("online lookup is opt-in and consumes an injected fetch", async () => {
    let calls = 0
    const stub: typeof fetch = (async () => {
      calls += 1
      return new Response(
        JSON.stringify({
          results: [
            {
              vulns: [
                {
                  id: "GHSA-aaaa-bbbb-cccc",
                  aliases: ["CVE-2099-0001"],
                  summary: "stub advisory",
                  database_specific: { severity: "HIGH" },
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }) as unknown as typeof fetch
    const report = await runDependencyAudit({
      root: ".",
      files: [
        {
          path: "package-lock.json",
          content: JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "": {},
              "node_modules/lodash": {
                version: "4.17.20",
                resolved: "https://registry.npmjs.org/lodash/-/lodash-4.17.20.tgz",
                integrity: "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
              },
            },
          }),
        },
      ],
      baselinePath: null,
      online: { enabled: true, fetch: stub },
    })
    expect(calls).toBe(1)
    expect(report.advisory.source).toBe("online")
    const online = report.findings.find((finding) => finding.message.includes("CVE-2099-0001"))
    expect(online).toBeDefined()
    expect(online?.severity).toBe("error")
  })

  test("a failed online lookup falls back to offline and records the hole", async () => {
    const stub: typeof fetch = (async () => {
      throw new Error("offline")
    }) as unknown as typeof fetch
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("vulnerable/package-lock.json")],
      baselinePath: null,
      online: { enabled: true, fetch: stub },
    })
    expect(report.unchecked).toContainEqual(
      expect.objectContaining({ path: "<online>", reason: "online-lookup-failed" }),
    )
    expect(report.findings.some((finding) => finding.message.includes("CVE-2021-23337"))).toBe(true)
  })

  test("the bundled snapshot round-trips through its trust-boundary parser", () => {
    const parsed = parseAdvisorySnapshot(JSON.stringify(OFFLINE_ADVISORY_SNAPSHOT))
    expect(parsed.version).toBe(OFFLINE_ADVISORY_SNAPSHOT.version)
    expect(parsed.advisories).toHaveLength(OFFLINE_ADVISORY_SNAPSHOT.advisories.length)
    expect(() => parseAdvisorySnapshot('{"schemaVersion":1}')).toThrow()
  })

  test("the reviewed JSON snapshot matches the bundled runtime snapshot", () => {
    const reviewed = parseAdvisorySnapshot(
      readFileSync(join(import.meta.dir, "fixtures/advisories/offline-snapshot.json"), "utf-8"),
    )
    expect(reviewed).toEqual(OFFLINE_ADVISORY_SNAPSHOT)
  })

  test("a parsing hole is visible, an unpinned range is not a parsing hole", async () => {
    const broken = await runDependencyAudit({
      root: ".",
      files: [fixture("broken/package-lock.json")],
      baselinePath: null,
    })
    expect(hasParsingHoles(broken)).toBe(true)
    const clean = await runDependencyAudit({
      root: ".",
      files: [fixture("clean/package-lock.json")],
      baselinePath: null,
    })
    expect(hasParsingHoles(clean)).toBe(false)
  })
})
