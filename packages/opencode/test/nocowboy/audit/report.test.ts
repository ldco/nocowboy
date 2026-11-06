import { describe, expect, test } from "bun:test"
import { pathToUri, renderText, toSarif } from "../../../src/nocowboy/audit/report"
import { applyLanguageCoverage, coreRegistry } from "../../../src/nocowboy/audit/registry"
import { validateSarif } from "./sarif-validator"
import { finding } from "./fixtures"

describe("toSarif", () => {
  test("emits a valid SARIF 2.1.0 log (critical)", () => {
    const findings = [
      finding(),
      finding({ severity: "critical", ruleId: "quality-ratchet/empty-catch-uncommented", symbol: "Bar.baz" }),
      finding({ language: "unknown", path: "src/legacy.zz", symbol: "legacy" }),
    ]
    const sarif = toSarif(findings)
    expect(validateSarif(sarif)).toEqual([])
    expect(sarif.version).toBe("2.1.0")
    expect(sarif.runs[0]!.tool.driver.name).toBe("NoCowboy Audit")
    expect(sarif.runs[0]!.results).toHaveLength(3)
  })

  test("emits a valid empty log", () => {
    expect(validateSarif(toSarif([]))).toEqual([])
    expect(toSarif([]).runs[0]!.results).toEqual([])
  })

  test("maps severity to SARIF levels and keeps confidence in properties", () => {
    const sarif = toSarif([
      finding({ severity: "critical", confidence: "hypothesis" }),
      finding({ severity: "info", symbol: "b" }),
    ])
    expect(sarif.runs[0]!.results[0]!.level).toBe("error")
    expect(sarif.runs[0]!.results[0]!.properties.confidence).toBe("hypothesis")
    expect(sarif.runs[0]!.results[1]!.level).toBe("note")
  })

  test("rule ids are language-qualified and ruleIndex points at the right descriptor", () => {
    const sarif = toSarif([finding({ language: "python" }), finding({ language: "typescript" })])
    const run = sarif.runs[0]!
    expect(run.tool.driver.rules.map((rule) => rule.id)).toEqual([
      "python/quality-ratchet/as-any",
      "typescript/quality-ratchet/as-any",
    ])
    run.results.forEach((result) => {
      expect(run.tool.driver.rules[result.ruleIndex]!.id).toBe(result.ruleId)
    })
  })

  test("paths become URI references without whitespace", () => {
    expect(pathToUri("packages/opencode/src/a b.ts")).toBe("packages/opencode/src/a%20b.ts")
    const sarif = toSarif([finding({ path: "packages/opencode/src/a b.ts" })])
    expect(validateSarif(sarif)).toEqual([])
    expect(sarif.runs[0]!.results[0]!.locations[0]!.physicalLocation.artifactLocation.uri).toBe(
      "packages/opencode/src/a%20b.ts",
    )
  })
})

describe("renderText", () => {
  test("shows severity, confidence and evidence for every finding", () => {
    const text = renderText([finding({ evidence: ["line 10 has as any", "ratchet count grew"] })])
    expect(text).toContain("packages/opencode/src/foo.ts:10")
    expect(text).toContain("WARNING")
    expect(text).toContain("confirmed")
    expect(text).toContain("line 10 has as any")
    expect(text).toContain("ratchet count grew")
    expect(text).toContain("typescript/quality-ratchet/as-any@1.0.0")
  })

  test("renders the unknown-language coverage warning", () => {
    const normalized = applyLanguageCoverage([finding({ language: "cobol" })], coreRegistry())
    const text = renderText(normalized.findings, { coverage: normalized.coverage })
    expect(text).toContain("unknown/quality-ratchet/as-any")
    expect(text).toContain("coverage: 1 finding(s) in unknown language (cobol)")
  })

  test("empty report is explicit", () => {
    expect(renderText([])).toBe("audit: no findings")
  })
})
