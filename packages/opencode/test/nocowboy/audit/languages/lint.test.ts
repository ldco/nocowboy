import { describe, expect, test } from "bun:test"
import {
  LANGUAGE_PACK_RULES,
  PACK_CATALOG,
} from "../../../../src/nocowboy/audit/languages/catalog"
import {
  assertRuleRegistryClean,
  isLanguagePackRule,
  lintRuleRegistry,
  ruleFixtureKey,
  RuleLintError,
  type RuleFixture,
} from "../../../../src/nocowboy/audit/languages/lint"
import { CORE_RULES, type AuditRule } from "../../../../src/nocowboy/audit/registry"
import { packRuleId } from "../../../../src/nocowboy/audit/languages/types"

function rule(language: string, id: string, overrides: Partial<AuditRule> = {}): AuditRule {
  return {
    language,
    id,
    version: "1.2.3",
    scope: "**/*.py",
    detector: "deterministic",
    autofixable: false,
    ...overrides,
  }
}

function fixturesForCatalog(): Map<string, RuleFixture> {
  const fixtures = new Map<string, RuleFixture>()
  for (const descriptor of PACK_CATALOG) {
    for (const entry of descriptor.rules) {
      fixtures.set(ruleFixtureKey(descriptor.language, packRuleId(descriptor.language, entry.id)), {
        bad: `bad ${entry.id}`,
        good: `good ${entry.id}`,
      })
    }
  }
  return fixtures
}

describe("rule registry lint", () => {
  test("the shipped language-pack registry is clean", () => {
    expect(lintRuleRegistry(LANGUAGE_PACK_RULES, fixturesForCatalog())).toEqual([])
  })

  test("core rules are clean without language-pack fixtures", () => {
    const core = CORE_RULES.filter((entry) => !isLanguagePackRule(entry))
    expect(lintRuleRegistry(core)).toEqual([])
  })

  test("rejects a duplicate (language, ruleId) even when the language case differs", () => {
    const issues = lintRuleRegistry([
      rule("python", "language/python/py-bare-except"),
      rule("Python", "language/python/py-bare-except"),
    ], new Map([
      [ruleFixtureKey("python", "language/python/py-bare-except"), { bad: "bad", good: "good" }],
    ]))
    expect(issues.map((issue) => issue.code)).toContain("duplicate-rule")
  })

  test("rejects an invalid semver", () => {
    const issues = lintRuleRegistry([rule("python", "py-bare-except", { version: "1.0" })])
    expect(issues.map((issue) => issue.code)).toContain("invalid-semver")
  })

  test("rejects an empty scope, an empty id and an unknown detector", () => {
    const issues = lintRuleRegistry([
      rule("python", " "),
      rule("python", "py-bare-except", { scope: " " }),
      rule("python", "py-dynamic-eval", { detector: "magic" as never }),
    ])
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["empty-id", "empty-scope", "invalid-detector"]),
    )
  })

  test("a language-pack rule without fixtures is a lint error, not a skip", () => {
    const issues = lintRuleRegistry([rule("python", "language/python/py-bare-except")])
    expect(issues).toEqual([
      {
        code: "missing-fixture",
        language: "python",
        ruleId: "language/python/py-bare-except",
        detail: "language-pack rule has no bad/good fixture",
      },
    ])
  })

  test("empty and identical fixtures are rejected", () => {
    const key = ruleFixtureKey("python", "language/python/py-bare-except")
    expect(lintRuleRegistry([rule("python", "language/python/py-bare-except")], new Map([[key, { bad: "", good: "" }]]))).toEqual([
      expect.objectContaining({ code: "invalid-fixture" }),
    ])
    expect(lintRuleRegistry([rule("python", "language/python/py-bare-except")], new Map([[key, { bad: "same", good: "same" }]]))).toEqual([
      expect.objectContaining({ code: "invalid-fixture" }),
    ])
  })

  test("a rule id that names a different language is rejected", () => {
    const issues = lintRuleRegistry([rule("python", "language/go/go-panic")])
    expect(issues.map((issue) => issue.code)).toContain("language-prefix-mismatch")
  })

  test("assertRuleRegistryClean throws with every issue attached", () => {
    expect(() => assertRuleRegistryClean([rule("python", "language/python/py-bare-except", { version: "x" })])).toThrow(
      RuleLintError,
    )
    try {
      assertRuleRegistryClean([rule("python", "language/python/py-bare-except", { version: "x" })])
    } catch (error) {
      expect(error).toBeInstanceOf(RuleLintError)
      expect((error as RuleLintError).issues.map((issue) => issue.code)).toEqual(
        expect.arrayContaining(["invalid-semver", "missing-fixture"]),
      )
    }
  })
})
