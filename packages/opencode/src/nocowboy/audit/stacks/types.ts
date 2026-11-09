/**
 * StackPack contract.
 *
 * A StackPack is a reusable package of "language + framework(s) + runtime or
 * tooling": how to detect it, the deterministic rules that hold for it, the
 * semantic prompt/context recipe it contributes and the corpus that proves the
 * rules are real. It is NOT a ProjectProfile: a profile (see `./profiles/`)
 * composes packs for one concrete repository; a pack is reused by many
 * projects and never carries project conventions or native gates.
 *
 * Three honesty rules drive the contract:
 *
 *   - a pack without a detection signal cannot register (`detection` must name
 *     at least one dependency, config file or file convention);
 *   - a framework we can detect but do not pack is `unchecked` with its name,
 *     never a silent clean (`UnsupportedStack`);
 *   - a pack's rules are runnable matchers with a bad/good fixture pair and a
 *     corpus case; prose without an executable payload is not a rule.
 *
 * Pure: no filesystem, no engine.
 */

import type { FindingDetector, FindingSeverity } from "../finding"

/** P0: profile-critical; P1: default catalogue; P2: developer extension. */
export const STACK_PRIORITIES = ["P0", "P1", "P2"] as const
export type StackPriority = (typeof STACK_PRIORITIES)[number]

/** What a pack kind is. Runtimes are recorded but never emit an unchecked hole. */
export const STACK_KINDS = ["framework", "library", "runtime"] as const
export type StackKind = (typeof STACK_KINDS)[number]

/**
 * Packs whose distributable is a native artifact (`.apk`/`.aab`/`.ipa`).
 *
 * A source audit proves their config, manifests and signing declarations, but
 * a native build and store signing are attestation: without an artifact the
 * report records them `unchecked`, never `clean`.
 */
export const MOBILE_STACK_IDS: ReadonlySet<string> = new Set(["capacitor", "flutter", "react-native"])

/** One file a stack rule reads. Rules are path-aware: `app/` means Next.js. */
export interface StackSource {
  /** Repository-relative, forward slashes. */
  path: string
  source: string
}

/**
 * Which file class a rule needs. A source rule reads code; a manifest rule
 * reads the package manifest (`Cargo.toml`, `package.json`), which the audit
 * otherwise treats as detection input only. A pack that declares no manifest
 * input never receives one, so a licence rule cannot silently read a file the
 * run did not select.
 */
export const STACK_RULE_INPUTS = ["source", "manifest"] as const
export type StackRuleInput = (typeof STACK_RULE_INPUTS)[number]

/** What detection looks for. At least one list must be non-empty. */
export interface StackDetectionSpec {
  /** Dependency names (package.json, pyproject, go.mod, Cargo.toml, ...). */
  dependencies: readonly string[]
  /** Config basenames relative to the package root, e.g. `next.config.ts`. */
  configFiles: readonly string[]
  /** Path conventions as regular expressions over a package-relative path. */
  conventions: readonly string[]
}

/** One occurrence produced by a runnable stack matcher. */
export interface StackRuleMatch {
  /** 1-based line of the first character that matched. */
  line: number
  /** Code snippet that proves the finding. */
  evidence: string
  /** Optional symbol scope; a missing symbol means file-level scope. */
  symbol?: string
  /** Rule-specific detail appended to the pack message. */
  message?: string
}

/** Bad/good snippet pair with the path each snippet is matched under. */
export interface StackRuleExamples {
  path: string
  bad: string
  good: string
}

/** A concrete, runnable rule. */
export interface StackRule {
  /** Short id unique within the pack, e.g. `public-secret`. */
  id: string
  version: string
  severity: FindingSeverity
  detector: FindingDetector
  scope: string
  message: string
  /** Runnable matcher over one file (path and source). */
  match: (file: StackSource) => StackRuleMatch[]
  /** File classes the rule must be given; default `["source"]`. */
  inputs?: readonly StackRuleInput[]
  examples: StackRuleExamples
  /** Why the pattern is a defect; pack-local, not copied framework prose. */
  rationale: string
  /** How to repair the defect, as a direction rather than a patch. */
  fix: string
  /** Reference the rule direction came from; never copied prose. */
  source: string
}

/** A corpus file: source plus the path that makes a path-aware rule fire. */
export interface StackCorpusFile {
  path: string
  source: string
}

export interface StackCorpusCleanCase {
  id: string
  files: readonly StackCorpusFile[]
}

export interface StackCorpusDefectCase {
  id: string
  files: readonly StackCorpusFile[]
  expected: readonly { ruleId: string; path: string }[]
}

/** Clean cases prove zero false positives; defect cases prove the rule fires. */
export interface StackCorpus {
  clean: readonly StackCorpusCleanCase[]
  defect: readonly StackCorpusDefectCase[]
}

/** The prompt/context recipe a pack contributes to the semantic pass. */
export interface StackPromptRecipe {
  /** Framework-specific defect classes to look for. */
  focus: readonly string[]
  /** Framework idioms and typical defects, as labels. */
  idioms: readonly string[]
  /** Which files the semantic pass should include for this framework. */
  contextRecipe: readonly string[]
}

/** The prompt recipe plus identity, as the semantic renderer receives it. */
export interface StackPromptSection extends StackPromptRecipe {
  id: string
  title: string
}

export interface StackPack {
  /** Canonical pack id, e.g. `nextjs`. */
  id: string
  title: string
  /** Canonical audit language id the pack's rules are registered under. */
  language: string
  /** Frameworks the pack covers, e.g. `["next"]`. */
  frameworks: readonly string[]
  priority: StackPriority
  kind: StackKind
  detection: StackDetectionSpec
  rules: readonly StackRule[]
  semantic: StackPromptRecipe
  corpus: StackCorpus
  source: string
  version: string
}

/** Registry id prefix for stack-pack rules. */
export const STACK_RULE_PREFIX = "stack/"

/** Registry id for one stack-pack rule, e.g. `stack/nextjs/public-secret`. */
export function stackRuleId(packId: string, id: string): string {
  return `${STACK_RULE_PREFIX}${packId}/${id}`
}

/**
 * Whether a registry rule id belongs to a StackPack. A stack rule runs only
 * inside a detected stack, so it never proves that the language as a whole is
 * scanned — language coverage asks `AuditRuleRegistry.hasLanguagePack`.
 */
export function isStackRuleId(id: string): boolean {
  return id.startsWith(STACK_RULE_PREFIX)
}

/** Registry descriptor kept in the lightweight catalogue (no matchers). */
export interface StackRuleDescriptor {
  id: string
  version: string
  severity: FindingSeverity
  detector: FindingDetector
  scope: string
  language: string
}

/** A detected stack instance: one pack in one package root of one repository. */
export interface DetectedStack {
  id: string
  title: string
  language: string
  frameworks: readonly string[]
  priority: StackPriority
  kind: StackKind
  /** Package root the stack was detected in; empty string is the repository root. */
  packageRoot: string
  /** Evidence strings naming the dependency, config file or convention. */
  evidence: readonly string[]
}

/** A detected framework with no pack: reported `unchecked`, never clean. */
export interface UnsupportedStack {
  id: string
  title: string
  /** Framework name the report prints. */
  framework: string
  packageRoot: string
  priority: StackPriority
  evidence: readonly string[]
  reason: "unsupported-stack"
}

export interface StackDetectionResult {
  /** Detected stacks with a pack, sorted by package root then id. */
  stacks: DetectedStack[]
  /** Detected frameworks without a pack, sorted by package root then framework. */
  unsupported: UnsupportedStack[]
  /** Number of package roots considered (directories with a manifest). */
  packages: number
}

export type StackCoverageStatus = "checked" | "unchecked" | "empty"

/** Per-rule finding count and the evidence that proves it, for the report. */
export interface StackRuleHit {
  ruleId: string
  findings: number
  /** One evidence line per hit, capped for the report. */
  evidence: readonly string[]
}

/** Per-run coverage row for one detected stack or one unsupported framework. */
export interface StackPackCoverage {
  id: string
  title: string
  language: string
  frameworks: readonly string[]
  priority: StackPriority
  packageRoot: string
  status: StackCoverageStatus
  /** Source files the pack read. */
  files: number
  findings: number
  /** Rule ids the pack declares. */
  rules: readonly string[]
  /** Rule ids that actually executed. Empty for a pack that did not load. */
  ranRules: readonly string[]
  /** Findings per rule with their evidence; empty when nothing fired. */
  ruleHits: readonly StackRuleHit[]
  evidence: readonly string[]
  /** Why a stack is `unchecked` or `empty`; absent when `checked`. */
  reason?: string
}

/** Loader seam: a pack is imported only when its stack is detected. */
export interface StackPackLoader {
  id: string
  load: () => Promise<StackPack>
}
