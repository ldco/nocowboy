import { describe, expect, test } from "bun:test"
import {
  AuditRuleRegistry,
  CORE_RULES,
  InvalidAuditRuleError,
  applyLanguageCoverage,
  coreRegistry,
} from "../../../src/nocowboy/audit/registry"
import { finding } from "./fixtures"

function rule(language: string, id: string, overrides: Partial<Parameters<AuditRuleRegistry["register"]>[0]> = {}) {
  return {
    language,
    id,
    version: "1.2.3",
    scope: "packages/opencode/src/**/*.ts",
    detector: "deterministic" as const,
    autofixable: false,
    ...overrides,
  }
}

describe("AuditRuleRegistry", () => {
  test("keys rules by (language, ruleId)", () => {
    const registry = new AuditRuleRegistry()
    registry.register(rule("typescript", "no-any"))
    registry.register(rule("python", "no-any"))
    expect(registry.size).toBe(2)
    expect(registry.get("typescript", "no-any")?.language).toBe("typescript")
    expect(registry.get("python", "no-any")?.language).toBe("python")
    expect(registry.get("rust", "no-any")).toBeUndefined()
  })

  test("normalizes language case and trims the rule id", () => {
    const registry = new AuditRuleRegistry()
    registry.register(rule("TypeScript", "  no-any  "))
    expect(registry.get("typescript", "no-any")?.id).toBe("no-any")
    expect(registry.language("TYPESCRIPT")).toBe("typescript")
  })

  test("rejects a duplicate (language, id)", () => {
    const registry = new AuditRuleRegistry()
    registry.register(rule("typescript", "no-any"))
    expect(() => registry.register(rule("typescript", "no-any"))).toThrow("duplicate audit rule (typescript, no-any)")
    expect(() => registry.register(rule("TypeScript", "no-any"))).toThrow("duplicate audit rule")
  })

  test("rejects an invalid semver", () => {
    const registry = new AuditRuleRegistry()
    expect(() => registry.register(rule("typescript", "bad-version", { version: "1.0" }))).toThrow(InvalidAuditRuleError)
    expect(() => registry.register(rule("typescript", "bad-version", { version: "not-semver" }))).toThrow("invalid semver")
    expect(registry.size).toBe(0)
  })

  test("rejects empty id, scope and invalid detector", () => {
    const registry = new AuditRuleRegistry()
    expect(() => registry.register(rule("typescript", " "))).toThrow("non-empty id")
    expect(() => registry.register(rule("typescript", "x", { scope: " " }))).toThrow("non-empty scope")
    expect(() => registry.register(rule("typescript", "x", { detector: "magic" as never }))).toThrow("invalid detector")
  })

  test("catalog is sorted by language then rule id and the core registry is valid", () => {
    const registry = coreRegistry()
    expect(registry.size).toBe(CORE_RULES.length)
    const rules = registry.rules()
    const keys = rules.map((item) => `${item.language}\u0000${item.id}`)
    expect(keys).toEqual([...keys].sort())
    expect([...new Set(rules.map((item) => item.language))]).toEqual([
      "any",
      "csharp",
      "css",
      "dart",
      "dependency",
      "elixir",
      "go",
      "html",
      "infra",
      "java",
      "json",
      "manifest",
      "markdown",
      "php",
      "python",
      "ruby",
      "rust",
      "shell",
      "sql",
      "toml",
      "typescript",
      "yaml",
    ])
  })

  test("a StackPack rule labels a finding but does not cover its language", () => {
    const registry = coreRegistry()
    // The Spring pack registers rules under `java`; they only run when the
    // stack is detected, so Java as a language still has no pack.
    expect(registry.get("java", "stack/spring-boot/jpa-n-plus-one")?.language).toBe("java")
    expect(registry.language("java")).toBe("java")
    expect(registry.hasLanguagePack("java")).toBe(false)
    expect(registry.hasLanguagePack("php")).toBe(false)
    expect(registry.hasLanguagePack("csharp")).toBe(true)
    expect(registry.languagePackLanguages()).not.toContain("java")
    expect(registry.languagePackLanguages()).toContain("python")
  })
})

describe("language coverage", () => {
  test("unknown language is preserved as unknown and recorded in coverage", () => {
    const registry = coreRegistry()
    const known = finding({ language: "typescript" })
    const unknown = finding({ language: "cobol", symbol: "PROGRAM-ID" })
    const result = applyLanguageCoverage([known, unknown], registry)

    expect(result.findings).toHaveLength(2)
    expect(result.findings[1]!.language).toBe("unknown")
    expect(result.coverage.unknownLanguages).toEqual(["cobol"])
    expect(result.coverage.languages).toContainEqual({
      language: "unknown",
      known: false,
      findings: 1,
      sources: ["cobol"],
    })
    // The id keeps the original language, so the unknown bucket cannot collide.
    expect(result.findings[1]!.id).toBe(unknown.id)
    expect(result.findings[1]!.id).not.toBe(known.id)
  })

  test("known language labels are canonicalized", () => {
    const registry = coreRegistry()
    const result = applyLanguageCoverage([finding({ language: "TypeScript" })], registry)
    expect(result.findings[0]!.language).toBe("typescript")
    expect(result.coverage.unknownLanguages).toEqual([])
    expect(result.coverage.languages).toEqual([
      { language: "typescript", known: true, findings: 1, sources: ["typescript"] },
    ])
  })

  test("findings from two unknown labels are both kept and both listed", () => {
    const registry = coreRegistry()
    const result = applyLanguageCoverage(
      [finding({ language: "cobol", symbol: "a" }), finding({ language: "fortran", symbol: "b" })],
      registry,
    )
    expect(result.findings).toHaveLength(2)
    expect(result.findings.every((item) => item.language === "unknown")).toBe(true)
    expect(result.coverage.unknownLanguages).toEqual(["cobol", "fortran"])
  })
})
