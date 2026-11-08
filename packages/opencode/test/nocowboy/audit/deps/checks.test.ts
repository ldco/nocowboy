import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runDependencyAudit } from "../../../../src/nocowboy/audit/deps/scan"
import { DEPS_RULE_IDS } from "../../../../src/nocowboy/audit/deps/findings"
import { parseDependencyFile } from "../../../../src/nocowboy/audit/deps/parsers"
import { toCycloneDx, renderSbom } from "../../../../src/nocowboy/audit/deps/sbom"
import type { SourceFile } from "../../../../src/nocowboy/audit/deps/types"

function fixture(relative: string): SourceFile {
  return {
    path: relative,
    content: readFileSync(join(import.meta.dir, "fixtures", relative), "utf-8"),
  }
}

function ruleFindings(report: Awaited<ReturnType<typeof runDependencyAudit>>, ruleId: string) {
  return report.findings.filter((finding) => finding.ruleId === ruleId)
}

describe("dependency checks: licenses, SBOM, versions", () => {
  test("a forbidden license is an error and a permissive one is not", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("composer/composer.lock")],
      baselinePath: null,
    })
    const licenses = ruleFindings(report, DEPS_RULE_IDS.license)
    expect(licenses).toHaveLength(1)
    expect(licenses[0]?.severity).toBe("error")
    expect(licenses[0]?.message).toContain("acme/gpl")
    expect(licenses[0]?.evidence).toContain("license: GPL-3.0-only")
  })

  test("SBOM lists resolved components deterministically with purls and licenses", () => {
    const parsed = parseDependencyFile(fixture("composer/composer.lock"))
    const first = toCycloneDx(parsed.dependencies)
    const second = toCycloneDx(parsed.dependencies)
    expect(renderSbom(first)).toBe(renderSbom(second))
    expect(first.bomFormat).toBe("CycloneDX")
    expect(first.specVersion).toBe("1.5")
    expect(first.serialNumber).toStartWith("urn:uuid:")
    expect(first.components.map((entry) => entry.purl)).toEqual([
      "pkg:composer/acme/gpl@1.0.0",
      "pkg:composer/symfony/console@6.4.0",
    ])
    const gpl = first.components.find((entry) => entry.name === "acme/gpl")
    expect(gpl?.licenses).toEqual([{ license: { id: "GPL-3.0", name: "GPL-3.0-only" } }])
  })

  test("outdated versions are compared with the bundled latest snapshot", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("vulnerable/package-lock.json")],
      baselinePath: null,
    })
    const outdated = ruleFindings(report, DEPS_RULE_IDS.outdated)
    expect(outdated.map((finding) => finding.message).join("\n")).toContain("lodash@4.17.20 is behind 4.17.21")
    expect(outdated.every((finding) => finding.severity === "info" || finding.severity === "warning")).toBe(true)
  })

  test("duplicate resolved versions are reported with every version", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("duplicates/package-lock.json")],
      baselinePath: null,
    })
    const duplicates = ruleFindings(report, DEPS_RULE_IDS.duplicate)
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]?.message).toContain("4.17.20, 4.17.21")
  })
})

describe("dependency checks: supply chain", () => {
  test("typosquatting finds an edit-distance neighbor of a popular package", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("typosquat/package-lock.json")],
      baselinePath: null,
    })
    const typos = ruleFindings(report, DEPS_RULE_IDS.typosquat)
    expect(typos).toHaveLength(1)
    expect(typos[0]?.message).toContain("possible typosquat: expres")
    expect(typos[0]?.evidence).toContain("closest: express")
  })

  test("lockfile integrity holes and mismatches are reported", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("integrity/package-lock.json")],
      baselinePath: null,
    })
    const integrity = ruleFindings(report, DEPS_RULE_IDS.lockfileIntegrity)
    expect(integrity.some((finding) => finding.severity === "critical" && finding.message.includes("mismatch"))).toBe(true)
    expect(integrity.some((finding) => finding.message.includes("has no integrity hash"))).toBe(true)
    const sources = ruleFindings(report, DEPS_RULE_IDS.unverifiedSource)
    expect(sources).toHaveLength(1)
    expect(sources[0]?.message).toContain("gitdep")
  })

  test("unpinned base images and CI actions are reported; digest/SHA pins are clean", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [],
      supplyChainFiles: [
        fixture("supply/Dockerfile"),
        { ...fixture("supply/.github/workflows/ci.yml"), path: ".github/workflows/ci.yml" },
      ],
      baselinePath: null,
    })
    const images = ruleFindings(report, DEPS_RULE_IDS.unpinnedImage)
    expect(images).toHaveLength(1)
    expect(images[0]?.message).toContain("node:latest")
    const actions = ruleFindings(report, DEPS_RULE_IDS.unpinnedAction)
    expect(actions).toHaveLength(2)
    expect(actions.map((finding) => finding.message).join("\n")).toContain("actions/checkout@v4")
    expect(actions.map((finding) => finding.message).join("\n")).toContain("docker://alpine:3")
  })
})

describe("dependency checks: peer and unused", () => {
  test("a resolved version outside a declared peer range is a conflict", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("peers/package.json"), fixture("peers/package-lock.json")],
      baselinePath: null,
    })
    const peers = ruleFindings(report, DEPS_RULE_IDS.peerConflict)
    expect(peers).toHaveLength(1)
    expect(peers[0]?.severity).toBe("error")
    expect(peers[0]?.message).toContain("requires react@>=17")
    expect(peers[0]?.message).toContain("installed 16.14.0")
  })

  test("a direct runtime dependency with no import is unused", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("manifest/package.json")],
      sourceFiles: [fixture("manifest/src/index.cjs")],
      baselinePath: null,
    })
    const unused = ruleFindings(report, DEPS_RULE_IDS.unused)
    expect(unused).toHaveLength(1)
    expect(unused[0]?.message).toContain("left-pad")
    expect(unused[0]?.evidence).toContain("no source file imports the package")
  })

  test("unused checking is reported as unchecked when no source was discovered", async () => {
    const report = await runDependencyAudit({
      root: ".",
      files: [fixture("manifest/package.json")],
      sourceFiles: [],
      baselinePath: null,
    })
    expect(report.unchecked).toContainEqual(
      expect.objectContaining({ path: "<unused>", reason: "no-sources" }),
    )
  })
})
