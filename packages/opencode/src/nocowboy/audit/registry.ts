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
import { STRUCTURE_RULES } from "./rules/structure"
import { RENAR_LANGUAGE, RENAR_RULE_IDS, RENAR_RULE_VERSION } from "./rules/renar"
import { UNSAFE_RULES } from "./rules/unsafe"
import { LANGUAGE_PACK_RULES } from "./languages/catalog"
import { CONTRACT_RULES } from "./rules/contract"
import { DEPS_RULES } from "./deps/registry"
import { STACK_RULES } from "./stacks/catalog"
import { isStackRuleId } from "./stacks/types"
import { BOUNDARY_RULES } from "./rules/boundary"
import { ASSET_RULES } from "./rules/assets/index"
import { CODE_QUALITY_RULES } from "./rules/code-quality"
import { SECURITY_RULES } from "./rules/security"
import { API_RULES } from "./contract/api"
import { DATABASE_RULES } from "./rules/database"
import { LEGAL_RULE_DESCRIPTORS } from "./legal/catalog"
import { DESIGN_RULES } from "./design"
import { UI_RULE_DESCRIPTORS } from "./ui/catalog"
import { DEVOPS_RULES } from "./rules/devops"
import { PERF_RULES } from "./perf/index"
import { RISE_RULES } from "./rules/architecture/catalog"
import { PM4_RULES } from "./stacks/profiles/puppetmaster-rules"
import { NOCOWBOY_RULES } from "./stacks/profiles/nocowboy"
import { registryDescriptor } from "./contract/domain/types"
import { blockingPolicyFor, type BlockingRuleSpec } from "./precision/policy"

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
  /**
   * When true the rule may gate a merge. A blocking rule MUST name at least one
   * clean-corpus case; registration refuses it otherwise. The precision gate
   * (`precision/registration.ts`) additionally proves those cases are clean and
   * that the rule produces no finding on them.
   */
  blocking?: boolean
  /** Clean-corpus case ids that prove the rule has no false positives. */
  cleanCorpus?: readonly string[]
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
    if (rule.blocking === true) {
      const cases = rule.cleanCorpus ?? []
      if (cases.length === 0 || cases.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
        throw new InvalidAuditRuleError(
          `blocking audit rule ${language}/${id} requires at least one clean-corpus case id`,
        )
      }
    }
    if (rule.cleanCorpus !== undefined && (!Array.isArray(rule.cleanCorpus) || rule.cleanCorpus.some((entry) => typeof entry !== "string" || entry.trim() === ""))) {
      throw new InvalidAuditRuleError(`audit rule ${language}/${id} has an invalid cleanCorpus declaration`)
    }
    const version = semver.valid(rule.version)
    if (!version) {
      throw new InvalidAuditRuleError(`audit rule ${language}/${id} has an invalid semver: ${rule.version}`)
    }
    const key = ruleKey(language, id)
    if (this.rulesByKey.has(key)) throw new DuplicateAuditRuleError(language, id)
    const stored: AuditRule = {
      language,
      id,
      version,
      scope: rule.scope.trim(),
      detector: rule.detector,
      autofixable: rule.autofixable,
      ...(rule.blocking === true ? { blocking: true } : {}),
      ...(rule.cleanCorpus !== undefined ? { cleanCorpus: [...rule.cleanCorpus] } : {}),
    }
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

  /**
   * Whether a language pack — not a StackPack — registers a rule for this
   * language. A stack rule runs only when its framework is detected, so its
   * presence must not make the language look scanned; coverage and diff-mode
   * completeness ask this question instead of `language()`.
   */
  hasLanguagePack(raw: string): boolean {
    const candidate = normalizeLanguage(raw)
    for (const rule of this.rulesByKey.values()) {
      if (rule.language === candidate && !isStackRuleId(rule.id)) return true
    }
    return false
  }

  /** Languages covered by a language pack, sorted. StackPacks are excluded. */
  languagePackLanguages(): string[] {
    const languages = new Set<string>()
    for (const rule of this.rulesByKey.values()) {
      if (!isStackRuleId(rule.id)) languages.add(rule.language)
    }
    return [...languages].sort()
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
  // File/function size and complexity rules are language-independent; append-only.
  ...STRUCTURE_RULES,
  // Contract-drift rules are language-independent; append-only. They sit
  // before the language packs because the packs are the catalog tail by
  // contract (`language-packs.test.ts`).
  ...CONTRACT_RULES,
  // Trust-boundary validation adapters (typescript, python); append-only.
  ...BOUNDARY_RULES,
  // Non-code asset scope (css, html, config, infra, sql, manifests); append-only.
  // These rules emit hypothesis/info findings: scope, not hard gates.
  ...ASSET_RULES,
  // Code-quality domain rules (stale comments, flaky tests, magic numbers); append-only.
  ...CODE_QUALITY_RULES,
  // Web-security domain rules (OWASP ASVS 5.0 / Top 10 / CWE-SANS); append-only.
  // Hypothesis findings: scope, not hard gates until the shared clean corpus
  // proves zero false positives for a rule.
  ...SECURITY_RULES.map(registryDescriptor),
  // API and database domains (OpenAPI/REST/gRPC/GraphQL/tRPC/WebSocket/webhooks,
  // SQL/migrations/ORM). Hypothesis findings: scope, not hard gates until a
  // shared clean-corpus case proves zero false positives.
  ...API_RULES.map(registryDescriptor),
  ...DATABASE_RULES.map(registryDescriptor),
  // DevOps adapters (containers, orchestration, edge, CI, topology); append-only.
  // Hypothesis findings: scope, not hard gates until a shared clean-corpus case
  // proves zero false positives.
  ...DEVOPS_RULES.map(registryDescriptor),
  // Performance domain (budgets, regressions, artifact-proven slow queries,
  // static markup/font checks); append-only. Measurements are
  // environment-dependent and the static rules are hypothesis, so nothing is
  // blocking until a shared clean-corpus case proves zero false positives.
  ...PERF_RULES.map(registryDescriptor),
  // RISE architecture contract (R/I/S/E, KISS, zero-BC, honest SOLID) and its
  // artifact profiles; append-only. Web/CLI/MCP checks are profile-scoped and
  // never presented as universal.
  ...RISE_RULES.map(registryDescriptor),
  // NoCowboy project profile (dogfooding): the harness's own stack. Append-only.
  // New gap rules are hypothesis posture until a shared clean-corpus case proves
  // zero false positives; every other check is reused from an owning domain.
  ...NOCOWBOY_RULES.map(registryDescriptor),
  // PuppetMaster 4 profile rules (native gates, retired MCP absence, Capacitor
  // shell); append-only. Profile-scoped, never a universal RISE pillar.
  ...PM4_RULES.map(registryDescriptor),
  // 152-ФЗ legal compliance domain (consent, localisation, rights, retention);
  // append-only. Hypothesis/manual posture: only clean-corpus rules may block.
  ...LEGAL_RULE_DESCRIPTORS.map(registryDescriptor),
  // Design/styles domain (tokens, typography, colour/theme, components, layout,
  // CSS architecture, visual regressions); append-only. Hypothesis posture:
  // only a rule the design clean fixture proves silent may advertise blocking.
  ...DESIGN_RULES.map(registryDescriptor),
  // UI/UX and accessibility domain (WCAG 2.2): semantic HTML, ARIA, labels,
  // contrast, keyboard, states, forms, dangerous actions, responsive and
  // i18n/RTL. Append-only; hypothesis posture until the clean corpus proves a
  // rule silent, so only the evidence-backed rules are blocking-eligible.
  ...UI_RULE_DESCRIPTORS.map(registryDescriptor),
  // StackPack rules (framework-specific: Next.js, SvelteKit, Nuxt); append-only.
  // The catalogue carries metadata only; the pack modules load on detection.
  ...STACK_RULES.map(
    (rule): AuditRule => ({
      language: rule.language,
      id: rule.id,
      version: rule.version,
      scope: rule.scope,
      detector: rule.detector,
      autofixable: false,
    }),
  ),
  // Dependency/supply-chain rules are language-independent; append-only.
  // They precede the language packs because the packs are the catalog tail by
  // contract (`language-packs.test.ts`).
  ...DEPS_RULES,
  // Language packs (typescript, python, go) remain the trailing group; append-only.
  ...LANGUAGE_PACK_RULES,
]

/** Attach the precision policy to a catalog rule without rewriting the catalog. */
export function withPrecisionPolicy(rule: AuditRule): AuditRule {
  const policy: BlockingRuleSpec | undefined = blockingPolicyFor(rule.language, rule.id)
  if (!policy) return rule
  return { ...rule, blocking: true, cleanCorpus: [...policy.cleanCorpus] }
}

/**
 * A registry populated with `CORE_RULES` and the precision policy.
 *
 * `CORE_RULES` stays the append-only catalog; the policy is layered on top so
 * the merge-gate posture has one source of truth (`precision/policy.ts`) and a
 * blocking rule cannot exist without a declared clean-corpus case.
 */
export function coreRegistry(): AuditRuleRegistry {
  const registry = new AuditRuleRegistry()
  for (const rule of CORE_RULES) registry.register(withPrecisionPolicy(rule))
  return registry
}
