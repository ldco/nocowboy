import { describe, expect, test } from "bun:test"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import { UNSAFE_RULES } from "../../../../src/nocowboy/audit/rules/unsafe"

describe("rule catalog", () => {
  test("every unsafe rule is registered in CORE_RULES with a semver", () => {
    const registry = coreRegistry()
    // The catalog is the invariant, not a hand-counted constant: a new rule must
    // be registered and must not collide with an existing one. A hardcoded length
    // went stale the first time a rule was added (9 rules, expected 8).
    const ids = UNSAFE_RULES.map((rule) => rule.ruleId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const rule of UNSAFE_RULES) {
      const registered = registry.get("typescript", rule.ruleId)
      expect(registered?.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(registered?.detector).toBe("deterministic")
    }
  })

  test("the finding rule ids are the baseline keys with the registry prefix", () => {
    expect(UNSAFE_RULES.map((rule) => rule.ruleId)).toEqual(UNSAFE_RULES.map((rule) => `quality-ratchet/${rule.id}`))
  })
})
