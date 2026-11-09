/**
 * Stack pack conformance.
 *
 * A pack is not trusted because it has the right shape on paper: conformance
 * executes it. The suite proves the five things a StackPack promises:
 *
 *   1. detection — at least one dependency, config file or file convention,
 *      and every convention compiles;
 *   2. catalog — an implemented pack's metadata matches the default catalogue
 *      (skipped for a P2 local pack, which has no catalogue row);
 *   3. rules — unique ids, valid semver/severity/detector, non-empty metadata,
 *      a matcher that fires on its bad fixture and stays silent on its good one;
 *   4. corpus — at least one clean and one defect case; a clean case produces
 *      no finding and a defect case produces exactly the expected rules on the
 *      expected paths;
 *   5. prompt — the semantic prompt/context recipe is not empty.
 *
 * Registration is gated twice, exactly like the language packs:
 *   1. `StackPackRegistry` refuses a loader whose id has no conformance suite;
 *   2. loading runs the suite and throws with every issue, so a pack without
 *      detection, fixtures, corpus or prompt never registers.
 */

import semver from "semver"
import { FINDING_DETECTORS, FINDING_SEVERITIES } from "../finding"
import type { StackCatalogEntry } from "./catalog"
import { scanStack } from "./scan"
import { STACK_CATALOG } from "./catalog"
import { isStackManifestPath } from "./manifest"
import {
  STACK_PRIORITIES,
  STACK_RULE_INPUTS,
  stackRuleId,
  type StackDetectionSpec,
  type StackPack,
  type StackRule,
} from "./types"

export const STACK_CONFORMANCE_SUITE_ID = "stack-pack-conformance"
export const STACK_CONFORMANCE_SUITE_VERSION = "1.0.0"

export type StackConformanceCheck = "catalog" | "detection" | "rules" | "corpus" | "prompt" | "priority"

export interface StackConformanceIssue {
  check: StackConformanceCheck
  pack: string
  detail: string
}

export interface StackConformanceInput {
  pack: StackPack
  /** Default catalogue row; absent for a P2 local pack. */
  descriptor?: StackCatalogEntry
}

export interface StackConformanceSuite {
  id: string
  version: string
  run: (input: StackConformanceInput) => StackConformanceIssue[]
}

export class StackPackConformanceError extends Error {
  readonly pack: string
  readonly issues: readonly StackConformanceIssue[]

  constructor(pack: string, issues: readonly StackConformanceIssue[]) {
    super(
      `stack pack ${pack} failed conformance with ${issues.length} issue(s): ${issues
        .map((issue) => `[${issue.check}] ${issue.detail}`)
        .join("; ")}`,
    )
    this.name = "StackPackConformanceError"
    this.pack = pack
    this.issues = issues
  }
}

export class MissingStackConformanceError extends Error {
  readonly pack: string

  constructor(pack: string) {
    super(`stack pack ${pack} has no conformance suite; a pack cannot register without one`)
    this.name = "MissingStackConformanceError"
    this.pack = pack
  }
}

function push(issues: StackConformanceIssue[], check: StackConformanceCheck, pack: string, detail: string): void {
  issues.push({ check, pack, detail })
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  const a = [...left].sort()
  const b = [...right].sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function detectionSignals(spec: StackDetectionSpec): number {
  return spec.dependencies.length + spec.configFiles.length + spec.conventions.length
}

function checkDetection(pack: StackPack, issues: StackConformanceIssue[]): void {
  if (detectionSignals(pack.detection) === 0) {
    push(issues, "detection", pack.id, "detection names no dependency, config file or convention")
  }
  for (const pattern of pack.detection.conventions) {
    try {
      new RegExp(pattern)
    } catch (error) {
      push(issues, "detection", pack.id, `convention ${pattern} is not a valid regex: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function checkPriority(pack: StackPack, issues: StackConformanceIssue[]): void {
  if (!(STACK_PRIORITIES as readonly string[]).includes(pack.priority)) {
    push(issues, "priority", pack.id, `invalid priority: ${pack.priority}`)
  }
}

function checkCatalog(input: StackConformanceInput, issues: StackConformanceIssue[]): void {
  const { pack, descriptor } = input
  if (!descriptor) return
  if (!descriptor.implemented) push(issues, "catalog", pack.id, "catalogue marks this pack as not implemented")
  if (pack.title !== descriptor.title) push(issues, "catalog", pack.id, "title differs from the catalogue")
  if (pack.language !== descriptor.language) push(issues, "catalog", pack.id, "language differs from the catalogue")
  if (pack.priority !== descriptor.priority) push(issues, "catalog", pack.id, "priority differs from the catalogue")
  if (pack.kind !== descriptor.kind) push(issues, "catalog", pack.id, "kind differs from the catalogue")
  if (pack.version !== descriptor.version) push(issues, "catalog", pack.id, "version differs from the catalogue")
  if (pack.source !== descriptor.source) push(issues, "catalog", pack.id, "source differs from the catalogue")
  if (!sameStrings(pack.frameworks, descriptor.frameworks)) {
    push(issues, "catalog", pack.id, "frameworks differ from the catalogue")
  }
  if (!sameStrings(pack.detection.dependencies, descriptor.detection.dependencies)) {
    push(issues, "catalog", pack.id, "detection dependencies differ from the catalogue")
  }
  if (!sameStrings(pack.detection.configFiles, descriptor.detection.configFiles)) {
    push(issues, "catalog", pack.id, "detection config files differ from the catalogue")
  }
  if (!sameStrings(pack.detection.conventions, descriptor.detection.conventions)) {
    push(issues, "catalog", pack.id, "detection conventions differ from the catalogue")
  }
  if (pack.rules.length !== descriptor.rules.length) {
    push(issues, "catalog", pack.id, `pack has ${pack.rules.length} rules, catalogue has ${descriptor.rules.length}`)
  }
  for (const catalogRule of descriptor.rules) {
    const packed = pack.rules.find((rule) => rule.id === catalogRule.id)
    if (!packed) {
      push(issues, "catalog", pack.id, `catalogue rule ${catalogRule.id} has no pack implementation`)
      continue
    }
    if (
      packed.version !== catalogRule.version ||
      packed.severity !== catalogRule.severity ||
      packed.detector !== catalogRule.detector ||
      packed.scope !== catalogRule.scope
    ) {
      push(issues, "catalog", pack.id, `rule ${catalogRule.id} metadata differs from the catalogue`)
    }
  }
}

function checkRules(pack: StackPack, issues: StackConformanceIssue[]): void {
  if (pack.rules.length === 0) push(issues, "rules", pack.id, "pack has no rules")
  const seen = new Set<string>()
  for (const rule of pack.rules) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(rule.id)) push(issues, "rules", pack.id, `invalid rule id: ${rule.id}`)
    if (seen.has(rule.id)) push(issues, "rules", pack.id, `duplicate rule id: ${rule.id}`)
    seen.add(rule.id)
    if (!semver.valid(rule.version)) push(issues, "rules", pack.id, `rule ${rule.id} has invalid semver: ${rule.version}`)
    if (!(FINDING_SEVERITIES as readonly string[]).includes(rule.severity)) {
      push(issues, "rules", pack.id, `rule ${rule.id} has invalid severity: ${rule.severity}`)
    }
    if (!(FINDING_DETECTORS as readonly string[]).includes(rule.detector)) {
      push(issues, "rules", pack.id, `rule ${rule.id} has invalid detector: ${rule.detector}`)
    }
    for (const [field, value] of [
      ["message", rule.message],
      ["scope", rule.scope],
      ["rationale", rule.rationale],
      ["fix", rule.fix],
      ["source", rule.source],
    ] as const) {
      if (!value.trim()) push(issues, "rules", pack.id, `rule ${rule.id} has an empty ${field}`)
    }
    checkInputs(pack, rule, issues)
    checkExamples(pack, rule, issues)
  }
}

/**
 * A rule that declares a manifest input must be exercised on a manifest: its
 * fixture path is what the run selects the file by, so a source path here would
 * prove the matcher on a file class the rule never receives.
 */
function checkInputs(pack: StackPack, rule: StackRule, issues: StackConformanceIssue[]): void {
  const inputs = rule.inputs ?? []
  for (const input of inputs) {
    if (!(STACK_RULE_INPUTS as readonly string[]).includes(input)) {
      push(issues, "rules", pack.id, `rule ${rule.id} declares unknown input: ${String(input)}`)
    }
  }
  if (inputs.includes("manifest") && !isStackManifestPath(rule.examples.path)) {
    push(
      issues,
      "rules",
      pack.id,
      `rule ${rule.id} reads a manifest but its fixture path ${rule.examples.path} is not one`,
    )
  }
}

function checkExamples(pack: StackPack, rule: StackRule, issues: StackConformanceIssue[]): void {
  const examples = rule.examples
  if (!examples.path.trim() || !examples.bad.trim() || !examples.good.trim()) {
    push(issues, "rules", pack.id, `rule ${rule.id} has no non-empty path/bad/good fixture`)
    return
  }
  if (examples.bad === examples.good) {
    push(issues, "rules", pack.id, `rule ${rule.id} has identical bad/good fixtures`)
    return
  }
  let bad: ReturnType<StackRule["match"]>
  let good: ReturnType<StackRule["match"]>
  try {
    bad = rule.match({ path: examples.path, source: examples.bad })
    good = rule.match({ path: examples.path, source: examples.good })
  } catch (error) {
    push(issues, "rules", pack.id, `rule ${rule.id} matcher threw: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (bad.length === 0) push(issues, "rules", pack.id, `rule ${rule.id} matcher does not fire on the bad fixture`)
  for (const match of bad) {
    if (match.line < 1 || !match.evidence.trim()) {
      push(issues, "rules", pack.id, `rule ${rule.id} produced an invalid match`)
    }
  }
  if (good.length > 0) push(issues, "rules", pack.id, `rule ${rule.id} matcher fires on the good fixture`)
}

function findingKey(ruleId: string, path: string): string {
  return `${ruleId}\u0000${path}`
}

function checkCorpus(pack: StackPack, issues: StackConformanceIssue[]): void {
  const { clean, defect } = pack.corpus
  if (clean.length === 0) push(issues, "corpus", pack.id, "corpus has no clean case")
  if (defect.length === 0) push(issues, "corpus", pack.id, "corpus has no defect case")
  const ruleIds = new Set(pack.rules.map((rule) => rule.id))

  for (const corpusCase of clean) {
    if (corpusCase.files.length === 0) {
      push(issues, "corpus", pack.id, `clean case ${corpusCase.id} has no files`)
      continue
    }
    const findings = scanStack(pack, corpusCase.files)
    if (findings.length > 0) {
      push(
        issues,
        "corpus",
        pack.id,
        `clean case ${corpusCase.id} produced ${findings.length} finding(s): ${findings.map((finding) => finding.ruleId).join(", ")}`,
      )
    }
  }

  for (const corpusCase of defect) {
    if (corpusCase.files.length === 0) {
      push(issues, "corpus", pack.id, `defect case ${corpusCase.id} has no files`)
      continue
    }
    if (corpusCase.expected.length === 0) {
      push(issues, "corpus", pack.id, `defect case ${corpusCase.id} expects no rule`)
      continue
    }
    for (const expected of corpusCase.expected) {
      if (!ruleIds.has(expected.ruleId)) {
        push(issues, "corpus", pack.id, `defect case ${corpusCase.id} expects unknown rule ${expected.ruleId}`)
      }
    }
    const produced = new Set(scanStack(pack, corpusCase.files).map((finding) => findingKey(finding.ruleId, finding.path)))
    const expected = new Set(
      corpusCase.expected.map((entry) => findingKey(stackRuleId(pack.id, entry.ruleId), entry.path)),
    )
    for (const key of expected) {
      if (!produced.has(key)) {
        push(issues, "corpus", pack.id, `defect case ${corpusCase.id} did not produce ${key.replace("\u0000", " on ")}`)
      }
    }
    for (const key of produced) {
      if (!expected.has(key)) {
        push(issues, "corpus", pack.id, `defect case ${corpusCase.id} produced unexpected ${key.replace("\u0000", " on ")}`)
      }
    }
  }
}

function checkPrompt(pack: StackPack, issues: StackConformanceIssue[]): void {
  for (const [field, value] of [
    ["focus", pack.semantic.focus],
    ["idioms", pack.semantic.idioms],
    ["contextRecipe", pack.semantic.contextRecipe],
  ] as const) {
    if (value.length === 0 || value.some((item) => !item.trim())) {
      push(issues, "prompt", pack.id, `semantic ${field} is empty`)
    }
  }
}

/** Run every conformance check for one pack. */
export function runStackConformance(input: StackConformanceInput): StackConformanceIssue[] {
  const issues: StackConformanceIssue[] = []
  checkPriority(input.pack, issues)
  checkDetection(input.pack, issues)
  checkCatalog(input, issues)
  checkRules(input.pack, issues)
  checkCorpus(input.pack, issues)
  checkPrompt(input.pack, issues)
  return issues
}

export const STACK_CONFORMANCE_SUITE: StackConformanceSuite = {
  id: STACK_CONFORMANCE_SUITE_ID,
  version: STACK_CONFORMANCE_SUITE_VERSION,
  run: runStackConformance,
}

export class StackConformanceRegistry {
  private readonly suites = new Map<string, StackConformanceSuite>()

  register(id: string, suite: StackConformanceSuite): void {
    const normalized = id.trim().toLowerCase()
    if (!normalized) throw new Error("conformance suite requires a non-empty pack id")
    if (!suite.id.trim() || !suite.version.trim()) throw new Error(`conformance suite for ${normalized} has no id/version`)
    if (this.suites.has(normalized)) throw new Error(`duplicate conformance suite for stack pack ${normalized}`)
    this.suites.set(normalized, suite)
  }

  has(id: string): boolean {
    return this.suites.has(id.trim().toLowerCase())
  }

  get(id: string): StackConformanceSuite | undefined {
    return this.suites.get(id.trim().toLowerCase())
  }

  packs(): string[] {
    return [...this.suites.keys()].sort()
  }
}

/** The shipped suite is registered for every implemented catalogue pack. */
export function defaultStackConformanceRegistry(): StackConformanceRegistry {
  const registry = new StackConformanceRegistry()
  for (const entry of STACK_CATALOG) {
    if (!entry.implemented) continue
    registry.register(entry.id, STACK_CONFORMANCE_SUITE)
  }
  return registry
}
