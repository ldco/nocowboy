/**
 * Versioned audit rule registry.
 *
 * The registry is keyed by `(language, ruleId)`: the same rule id may exist in
 * several languages and must not overwrite itself. A rule's `version` is semver
 * so a finding can name the exact rule revision that produced it.
 *
 * Language coverage is explicit. A finding whose language has no registered
 * rule is not dropped: it is rewritten to `language: "unknown"` and the
 * original label is recorded in the coverage report. Its stable id keeps the
 * original language, so two unknown-language findings cannot collide.
 *
 * Pure: no filesystem, no engine.
 */

import semver from "semver"
import {
  FINDING_DETECTORS,
  type AuditFinding,
  type FindingDetector,
} from "./finding"
import { DUPLICATION_RULE } from "./rules/duplication"
import { GRAPH_RULES } from "./rules/graph"
import { RENAR_LANGUAGE, RENAR_RULE_IDS, RENAR_RULE_VERSION } from "./rules/renar"
import { UNSAFE_RULES } from "./rules/unsafe"
import { LANGUAGE_PACK_RULES } from "./languages/catalog"
import { CONTRACT_RULES } from "./rules/contract"
import { BOUNDARY_RULES } from "./rules/boundary"

export interface AuditRule {
  /** Canonical lowercase language id, e.g. `typescript`, `python`, `c++`. */
  language: string
  /** Rule id unique within the language. */
  id: string
  /** Semver of this rule revision. */
  version: string
  /** What the rule inspects, e.g. a glob. */
  scope: string
  detector: FindingDetector
  autofixable: boolean
}

export class AuditRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AuditRuleError"
  }
}

export class DuplicateAuditRuleError extends AuditRuleError {
  constructor(language: string, id: string) {
    super(`duplicate audit rule (${language}, ${id})`)
    this.name = "DuplicateAuditRuleError"
  }
}

export class InvalidAuditRuleError extends AuditRuleError {
  constructor(message: string) {
    super(message)
    this.name = "InvalidAuditRuleError"
  }
}

export function normalizeLanguage(language: string): string {
  return language.trim().toLowerCase() || "unknown"
}

function ruleKey(language: string, id: string): string {
  return `${language}\u0000${id.trim()}`
}

function copyRule(rule: AuditRule): AuditRule {
  return { ...rule }
}

export class AuditRuleRegistry {
  private readonly rulesByKey = new Map<string, AuditRule>()

  /** Register a rule. Rejects duplicate `(language, id)` and invalid semver. */
  register(rule: AuditRule): AuditRule {
    const language = normalizeLanguage(rule.language)
    const id = rule.id.trim()
    if (!id) throw new InvalidAuditRuleError("audit rule requires a non-empty id")
    if (!rule.scope.trim()) throw new InvalidAuditRuleError(`audit rule ${language}/${id} requires a non-empty scope`)
    if (!(FINDING_DETECTORS as readonly string[]).includes(rule.detector)) {
      throw new InvalidAuditRuleError(`audit rule ${language}/${id} has an invalid detector: ${rule.detector}`)
    }
    if (typeof rule.autofixable !== "boolean") {
      throw new InvalidAuditRuleError(`audit rule ${language}/${id} requires a boolean autofixable flag`)
    }
    const version = semver.valid(rule.version)
    if (!version) {
      throw new InvalidAuditRuleError(`audit rule ${language}/${id} has an invalid semver: ${rule.version}`)
    }
    const key = ruleKey(language, id)
    if (this.rulesByKey.has(key)) throw new DuplicateAuditRuleError(language, id)
    const stored: AuditRule = { language, id, version, scope: rule.scope.trim(), detector: rule.detector, autofixable: rule.autofixable }
    this.rulesByKey.set(key, stored)
    return copyRule(stored)
  }

  get(language: string, id: string): AuditRule | undefined {
    const rule = this.rulesByKey.get(ruleKey(normalizeLanguage(language), id))
    return rule ? copyRule(rule) : undefined
  }

  has(language: string, id: string): boolean {
    return this.rulesByKey.has(ruleKey(normalizeLanguage(language), id))
  }

  /** Canonical spelling of a language when at least one rule is registered for it. */
  language(raw: string): string | undefined {
    const candidate = normalizeLanguage(raw)
    for (const rule of this.rulesByKey.values()) {
      if (rule.language === candidate) return candidate
    }
    return undefined
  }

  /** Catalog, sorted by language then rule id for stable output. */
  rules(): AuditRule[] {
    return [...this.rulesByKey.values()]
      .map(copyRule)
      .sort((a, b) => a.language.localeCompare(b.language) || a.id.localeCompare(b.id))
  }

  get size(): number {
    return this.rulesByKey.size
  }
}

export interface LanguageCoverage {
  /** Canonical language, or `"unknown"` for the unregistered bucket. */
  language: string
  known: boolean
  findings: number
  /** Original labels folded into this bucket (all of them for `unknown`). */
  sources: string[]
}

export interface AuditCoverage {
  languages: LanguageCoverage[]
  /** Original labels of unknown languages, sorted and unique. */
  unknownLanguages: string[]
  findings: number
}

export interface NormalizedFindings {
  findings: AuditFinding[]
  coverage: AuditCoverage
}

/**
 * Rewrite each finding's language to its canonical registry spelling, or to
 * `"unknown"` when the registry has no rule for it, and report coverage.
 *
 * The stable id is left untouched: it was computed from the original language,
 * so collapsing labels to `"unknown"` cannot create cross-language id
 * collisions or merge distinct defects.
 */
export function applyLanguageCoverage(
  findings: readonly AuditFinding[],
  registry: AuditRuleRegistry,
): NormalizedFindings {
  const known = new Map<string, LanguageCoverage>()
  let unknownCount = 0
  const unknownSources = new Set<string>()
  const normalized: AuditFinding[] = []

  for (const finding of findings) {
    const canonical = registry.language(finding.language)
    if (canonical) {
      const entry = known.get(canonical) ?? { language: canonical, known: true, findings: 0, sources: [canonical] }
      entry.findings += 1
      known.set(canonical, entry)
      normalized.push({ ...finding, language: canonical })
      continue
    }
    const original = normalizeLanguage(finding.language)
    unknownSources.add(original)
    unknownCount += 1
    normalized.push({ ...finding, language: "unknown" })
  }

  const languages = [...known.values()].sort((a, b) => a.language.localeCompare(b.language))
  if (unknownCount > 0) {
    languages.push({
      language: "unknown",
      known: false,
      findings: unknownCount,
      sources: [...unknownSources].sort(),
    })
  }

  return {
    findings: normalized,
    coverage: {
      languages,
      unknownLanguages: [...unknownSources].sort(),
      findings: findings.length,
    },
  }
}

/**
 * The harness rules that actually exist today. Kept here, not in a detector,
 * so `nocowboy audit rules` and the report have one source of truth.
 */
export const CORE_RULES: readonly AuditRule[] = [
  {
    language: "typescript",
    id: "quality-ratchet/as-any",
    version: "1.0.0",
    scope: "{packages/opencode,packages/core,packages/llm}/src/**/*.ts",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: "typescript",
    id: "quality-ratchet/empty-catch-uncommented",
    version: "1.0.0",
    scope: "{packages/opencode,packages/core,packages/llm}/src/**/*.ts",
    detector: "deterministic",
    autofixable: false,
  },
  DUPLICATION_RULE,
  {
    language: "typescript",
    id: "audit-verification/unverified-semantic-finding",
    version: "1.0.0",
    scope: "{packages/opencode,packages/core,packages/llm}/src/**/*.ts",
    detector: "semantic",
    autofixable: false,
  },
  {
    language: RENAR_LANGUAGE,
    id: RENAR_RULE_IDS.posWithoutNeg,
    version: RENAR_RULE_VERSION,
    scope: "verify directives with the negative-case marker convention",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: RENAR_LANGUAGE,
    id: RENAR_RULE_IDS.survivingMutant,
    version: RENAR_RULE_VERSION,
    scope: "changed files evaluated in a mutated temp copy",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: RENAR_LANGUAGE,
    id: RENAR_RULE_IDS.spotCheckMissing,
    version: RENAR_RULE_VERSION,
    scope: "changed files without a mutation spot-check or attestation",
    detector: "deterministic",
    autofixable: false,
  },
  {
    language: RENAR_LANGUAGE,
    id: RENAR_RULE_IDS.scopeCreep,
    version: RENAR_RULE_VERSION,
    scope: "changed files outside the declared task scope",
    detector: "deterministic",
    autofixable: false,
  },
  ...UNSAFE_RULES.map(
    (rule): AuditRule => ({
      language: "typescript",
      id: rule.ruleId,
      version: rule.version,
      scope: rule.scope,
      detector: rule.detector,
      autofixable: false,
    }),
  ),
  // Graph rules are language-independent; append-only.
  ...GRAPH_RULES,
  // Contract-drift rules are language-independent; append-only. They sit
  // before the language packs because the packs are the catalog tail by
  // contract (`language-packs.test.ts`).
  ...CONTRACT_RULES,
  // Trust-boundary validation adapters (typescript, python); append-only.
  ...BOUNDARY_RULES,
  // Language packs (typescript, python, go) remain the trailing group; append-only.
  ...LANGUAGE_PACK_RULES,
]

/** A registry populated with `CORE_RULES`. */
export function coreRegistry(): AuditRuleRegistry {
  const registry = new AuditRuleRegistry()
  for (const rule of CORE_RULES) registry.register(rule)
  return registry
}
