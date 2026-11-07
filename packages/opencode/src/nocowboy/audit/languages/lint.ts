/**
 * Rule registry lint.
 *
 * The registry accepts a rule only when its identity is sound. This module
 * checks the invariants the registry relies on and the ones a pack adds:
 *
 * - `(language, ruleId)` is unique after normalization;
 * - `version` is semver and `scope` is not blank;
 * - the detector is one the finding contract knows;
 * - a language-pack rule id is prefixed with its own language;
 * - every language-pack rule has a non-empty bad/good fixture pair.
 *
 * The fixture requirement is deliberately scoped: core rules (quality ratchet,
 * graph, contract) are exercised by their own suites, while a language pack is
 * metadata plus matchers, so a rule without fixtures would be a silent skip.
 * Callers can widen the requirement through `requireFixtures`.
 *
 * Pure: no filesystem, no engine.
 */

import semver from "semver"
import { FINDING_DETECTORS } from "../finding"
import type { AuditRule } from "../registry"

export interface RuleFixture {
  bad: string
  good: string
}

type RuleLintCode =
  | "empty-language"
  | "empty-id"
  | "empty-scope"
  | "invalid-detector"
  | "invalid-semver"
  | "duplicate-rule"
  | "language-prefix-mismatch"
  | "missing-fixture"
  | "invalid-fixture"

export interface RuleLintIssue {
  code: RuleLintCode
  language: string
  ruleId: string
  detail: string
}

interface RuleLintOptions {
  /** Override which rules must carry a bad/good fixture. Default: language-pack rules. */
  requireFixtures?: (rule: AuditRule) => boolean
}

export class RuleLintError extends Error {
  readonly issues: readonly RuleLintIssue[]

  constructor(issues: readonly RuleLintIssue[]) {
    super(
      `audit rule registry failed lint with ${issues.length} issue(s): ${issues
        .map((issue) => `${issue.code} ${issue.language}/${issue.ruleId} (${issue.detail})`)
        .join("; ")}`,
    )
    this.name = "RuleLintError"
    this.issues = issues
  }
}

export function normalizeRuleLanguage(language: string): string {
  return language.trim().toLowerCase()
}

/** Fixture lookup key; matches the registry's `(language, ruleId)` identity. */
export function ruleFixtureKey(language: string, ruleId: string): string {
  return `${normalizeRuleLanguage(language)}\u0000${ruleId.trim()}`
}

/** Language-pack rules are fixture-driven; every other rule owns its own suite. */
export function isLanguagePackRule(rule: AuditRule): boolean {
  return rule.id.trim().startsWith("language/")
}

const PACK_RULE_PREFIX = /^language\/([^/]+)\//

function languageFromRuleId(ruleId: string): string | undefined {
  const match = PACK_RULE_PREFIX.exec(ruleId.trim())
  const language = match?.[1]
  return language ? language.toLowerCase() : undefined
}

function push(issues: RuleLintIssue[], rule: AuditRule, code: RuleLintCode, detail: string): void {
  issues.push({ code, language: normalizeRuleLanguage(rule.language), ruleId: rule.id.trim(), detail })
}

/**
 * Lint a rule list. `fixtures` is keyed by `ruleFixtureKey(language, ruleId)`.
 * Missing fixtures are reported, never skipped, when the rule is fixture-driven.
 */
export function lintRuleRegistry(
  rules: readonly AuditRule[],
  fixtures: ReadonlyMap<string, RuleFixture> = new Map(),
  options: RuleLintOptions = {},
): RuleLintIssue[] {
  const issues: RuleLintIssue[] = []
  const seen = new Set<string>()
  const requireFixtures = options.requireFixtures ?? isLanguagePackRule

  for (const rule of rules) {
    const language = normalizeRuleLanguage(rule.language)
    const id = rule.id.trim()

    if (!language) push(issues, rule, "empty-language", "language is empty")
    if (!id) push(issues, rule, "empty-id", "rule id is empty")
    if (!rule.scope.trim()) push(issues, rule, "empty-scope", "scope is empty")
    if (!(FINDING_DETECTORS as readonly string[]).includes(rule.detector)) {
      push(issues, rule, "invalid-detector", `unknown detector: ${rule.detector}`)
    }
    if (!semver.valid(rule.version)) push(issues, rule, "invalid-semver", `version is not semver: ${rule.version}`)

    const key = ruleFixtureKey(language, id)
    if (seen.has(key)) {
      push(issues, rule, "duplicate-rule", `duplicate (language, ruleId): ${language}/${id}`)
    } else {
      seen.add(key)
    }

    const declaredLanguage = languageFromRuleId(id)
    if (declaredLanguage && declaredLanguage !== language) {
      push(
        issues,
        rule,
        "language-prefix-mismatch",
        `rule id names language ${declaredLanguage} but is registered under ${language}`,
      )
    }

    const fixture = fixtures.get(key)
    if (!fixture) {
      if (requireFixtures(rule)) push(issues, rule, "missing-fixture", "language-pack rule has no bad/good fixture")
      continue
    }
    if (!fixture.bad.trim() || !fixture.good.trim()) {
      push(issues, rule, "invalid-fixture", "bad and good fixtures must both be non-empty")
      continue
    }
    if (fixture.bad === fixture.good) {
      push(issues, rule, "invalid-fixture", "bad and good fixtures are identical")
    }
  }

  return issues
}

/** Lint or throw; the registration gate uses this so a broken rule never registers. */
export function assertRuleRegistryClean(
  rules: readonly AuditRule[],
  fixtures: ReadonlyMap<string, RuleFixture> = new Map(),
  options: RuleLintOptions = {},
): void {
  const issues = lintRuleRegistry(rules, fixtures, options)
  if (issues.length > 0) throw new RuleLintError(issues)
}
