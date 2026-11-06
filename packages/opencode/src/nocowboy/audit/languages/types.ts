/**
 * Language pack contract.
 *
 * A pack is the audit's knowledge about one language: how to detect a project
 * that uses it, what the tree-sitter adapter can prove about it, and a set of
 * runnable detectors. The pack references where its direction came from
 * (`books/...`, language specifications, linters) but never copies prose: the
 * only executable payload is `rules[].match`.
 *
 * Loading is on demand (`registry.ts`): a pack module is imported only when
 * detection finds its language. `catalog.ts` keeps the lightweight rule
 * metadata that `CORE_RULES` needs without importing matchers or examples.
 */

import type { FindingDetector, FindingSeverity } from "../finding"

/** Best call-edge confidence the parser adapter can provide for the language. */
export type PackCallConfidence = "exact" | "heuristic" | "none"

/** What detection looks for. Extensions omit the leading dot. */
export interface LanguageDetectionSpec {
  extensions: readonly string[]
  manifests: readonly string[]
}

/** Parser capability matrix entry for this pack's language. */
export interface ParserCapabilities {
  parse: boolean
  definitions: boolean
  calls: boolean
  confidence: PackCallConfidence
}

/** One occurrence produced by a runnable matcher. */
export interface RuleMatch {
  /** 1-based line of the first character that matched. */
  line: number
  /** Code snippet that proves the finding. */
  evidence: string
  /** Optional symbol scope; a missing symbol means file-level scope. */
  symbol?: string
  /** Rule-specific detail appended to the pack message. */
  message?: string
}

/** Bad/good snippet pair. The test asserts the matcher fires on bad, not good. */
interface RuleExamples {
  bad: string
  good: string
}

/** A concrete detector, not prose. */
interface LanguageRule {
  /** Short id unique within the pack, e.g. `mutable-default-argument`. */
  id: string
  version: string
  severity: FindingSeverity
  detector: FindingDetector
  scope: string
  message: string
  /** True when the rule belongs to the security subset of the pack. */
  security: boolean
  /** Runnable matcher over one file's source text. */
  match: (source: string) => RuleMatch[]
  examples: RuleExamples
  /** Why the pattern is a defect; pack-local, not copied book prose. */
  rationale: string
  /** How to repair the defect, as a direction rather than a patch. */
  fix: string
  /** Reference the rule direction came from; never book prose. */
  source: string
}

/**
 * Rule as written in `<lang>/rules.ts`: the executable payload and examples,
 * without the explanatory metadata that `<lang>/pack.ts` attaches.
 */
export type LanguageRuleSpec = Omit<LanguageRule, "rationale" | "fix">

/** Attach pack-local rationale/fix notes to every detector. */
export function annotateRules(
  specs: readonly LanguageRuleSpec[],
  notes: Readonly<Record<string, Pick<LanguageRule, "rationale" | "fix">>>,
): LanguageRule[] {
  return specs.map((spec) => {
    const note = notes[spec.id]
    if (!note) throw new Error(`language pack rule ${spec.id} has no rationale/fix note`)
    return { ...spec, ...note }
  })
}

/** Security subset entry: which rule, what threat, what control removes it. */
interface SecurityRuleNote {
  rule: string
  threat: string
  control: string
}

export interface LanguagePack {
  /** Canonical lowercase language id, e.g. `typescript`, `python`, `go`. */
  language: string
  title: string
  detection: LanguageDetectionSpec
  parser: ParserCapabilities
  rules: readonly LanguageRule[]
  /** Security subset of `rules`, with threat and control. */
  security: readonly SecurityRuleNote[]
  /** Idioms and typical defects, as classification labels only. */
  idioms: readonly string[]
  testConventions: readonly string[]
  /** Reference list for the whole pack. */
  source: string
  version: string
}

/** Registry id prefix for language-pack rules. */
export function packRuleId(language: string, id: string): string {
  return `language/${language}/${id}`
}

/**
 * Declarative surface of a pack, used to measure its budget. Matcher functions
 * are not serializable and are replaced by their ids, so the estimate reflects
 * what a loaded pack actually costs: rules, examples, idioms and conventions.
 */
export function estimatePackTokens(pack: LanguagePack): number {
  const payload = {
    language: pack.language,
    title: pack.title,
    detection: pack.detection,
    parser: pack.parser,
    rules: pack.rules.map((rule) => ({
      id: rule.id,
      version: rule.version,
      severity: rule.severity,
      detector: rule.detector,
      scope: rule.scope,
      message: rule.message,
      security: rule.security,
      examples: rule.examples,
      rationale: rule.rationale,
      fix: rule.fix,
      source: rule.source,
    })),
    security: pack.security,
    idioms: pack.idioms,
    testConventions: pack.testConventions,
    source: pack.source,
    version: pack.version,
  }
  return Math.ceil(JSON.stringify(payload).length / 4)
}
