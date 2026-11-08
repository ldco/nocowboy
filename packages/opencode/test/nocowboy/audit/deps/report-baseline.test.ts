import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runDependencyAudit } from "../../../../src/nocowboy/audit/deps/scan"
import { renderDepsSection, renderDepsText } from "../../../../src/nocowboy/audit/deps/report"
import { writeDepsBaseline } from "../../../../src/nocowboy/audit/deps/baseline"
import type { SourceFile } from "../../../../src/nocowboy/audit/deps/types"

const temp = mkdtempSync(join(tmpdir(), "nocowboy-deps-"))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

function fixture(relative: string): SourceFile {
  return {
    path: relative,
    content: readFileSync(join(import.meta.dir, "fixtures", relative), "utf-8"),
  }
}

describe("dependency report and baseline", () => {
  test("the deps section names severity, CVE, package and evidence", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("vulnerable/package-lock.json")],
      baselinePath: null,
    })
    const section = renderDepsSection(report)
    expect(section).toContain("## Dependency audit (supply chain)")
    expect(section).toContain("| severity | rule | CVE | package | evidence |")
    expect(section).toContain("CVE-2021-23337")
    expect(section).toContain("package: npm/lodash@4.17.20")
    expect(section).toContain("| error | `deps/cve` | CVE-2021-23337 | npm/lodash@4.17.20 |")
    expect(section).toContain("SBOM:")
    expect(renderDepsText(report)).toContain("audit deps:")
  })

  test("a baseline turns known findings into legacy and reports new ones", async () => {
    const findings = await runDependencyAudit({
      root: ".",
      files: [fixture("vulnerable/package-lock.json")],
      baselinePath: null,
    })
    const baselinePath = join(temp, "deps-baseline.json")
    writeDepsBaseline(baselinePath, findings.findings)

    const accepted = await runDependencyAudit({
      root: ".",
      files: [fixture("vulnerable/package-lock.json")],
      baselinePath,
    })
    expect(accepted.baseline?.ok).toBe(true)
    expect(accepted.baseline?.newFindings).toEqual([])
    expect(accepted.baseline?.legacyFindings).toHaveLength(findings.findings.length)

    const emptyBaselinePath = join(temp, "empty-deps-baseline.json")
    writeDepsBaseline(emptyBaselinePath, [])
    const fresh = await runDependencyAudit({
      root: ".",
      files: [fixture("vulnerable/package-lock.json")],
      baselinePath: emptyBaselinePath,
    })
    expect(fresh.baseline?.ok).toBe(false)
    expect(fresh.baseline?.newFindings).toHaveLength(findings.findings.length)
  })

  test("the SBOM is written when a path is supplied", async () => {
    const sbomPath = join(temp, "deps.sbom.json")
    const report = await runDependencyAudit({
      root: temp,
      files: [fixture("clean/package-lock.json")],
      baselinePath: null,
      sbomPath,
    })
    const written: unknown = JSON.parse(readFileSync(sbomPath, "utf-8"))
    expect(written).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.5" })
    expect(report.sbom.components).toHaveLength(3)
  })

  test("a baseline file is optional and its absence is not an error", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("clean/package-lock.json")],
      baselinePath: join(temp, "does-not-exist.json"),
    })
    expect(report.baseline?.newFindings).toEqual([])
    expect(report.baseline?.ok).toBe(true)
    expect(report.findings).toEqual([])
  })

  test("unchecked inputs are rendered, so an unparsable lockfile is visible", async () => {
    const broken = await runDependencyAudit({
      root: ".",
      files: [fixture("broken/package-lock.json")],
      baselinePath: null,
    })
    const section = renderDepsSection(broken)
    expect(section).toContain("### Unchecked dependency inputs")
    expect(section).toContain("unparsable")
    expect(section).toContain("package-lock.json")
  })
})
