/**
 * Language pack and adapter conformance.
 *
 * A pack is not trusted because it has the right shape on paper: conformance
 * executes it. The suite proves detection (each extension and manifest selects
 * the pack), parser honesty (declared capabilities match the capability
 * matrix), adapter ownership (every extension has an adapter and boundary
 * adapters match the boundary catalog), runnable rules (a bad fixture fires and
 * a good fixture stays silent), registry lint and explicit unsupported
 * coverage.
 *
 * Registration is gated twice:
 * 1. `LanguagePackRegistry` refuses a loader whose language has no conformance
 *    suite (`MissingConformanceSuiteError`), so a new pack cannot be wired in
 *    without declaring its suite.
 * 2. Loading a pack runs the suite and throws `PackConformanceError` with every
 *    issue, so a pack without rules or fixtures never registers.
 *
 * `runShippedConformance` is the CI-facing report: it loads every shipped pack,
 * checks fixture files on disk for adapters, and probes unsupported coverage.
 * Only that report imports boundary adapters; pack registration stays lazy.
 */

import { FINDING_DETECTORS, FINDING_SEVERITIES } from "../finding"
import { capabilityForExtension } from "../capability"
import { PACK_CATALOG, type PackAdapterDescriptor, type PackDescriptor } from "./catalog"
import { detectLanguages } from "./detect"
import { lintRuleRegistry, ruleFixtureKey, type RuleFixture } from "./lint"
import { packRuleId, type LanguagePack } from "./types"
import { BOUNDARY_EXTENSIONS } from "./boundary/catalog"

export const PACK_CONFORMANCE_SUITE_ID = "language-pack-conformance"
export const PACK_CONFORMANCE_SUITE_VERSION = "1.0.0"

type ConformanceCheck =
  | "catalog"
  | "detection"
  | "parser"
  | "adapters"
  | "rules"
  | "fixtures"
  | "coverage"
  | "registry"

export interface ConformanceIssue {
  check: ConformanceCheck
  language: string
  detail: string
}

interface PackConformanceInput {
  pack: LanguagePack
  descriptor: PackDescriptor
}

interface ConformanceSuite {
  id: string
  version: string
  run: (input: PackConformanceInput) => ConformanceIssue[]
}

export class PackConformanceError extends Error {
  readonly language: string
  readonly issues: readonly ConformanceIssue[]

  constructor(language: string, issues: readonly ConformanceIssue[]) {
    super(
      `language pack ${language} failed conformance with ${issues.length} issue(s): ${issues
        .map((issue) => `[${issue.check}] ${issue.detail}`)
        .join("; ")}`,
    )
    this.name = "PackConformanceError"
    this.language = language
    this.issues = issues
  }
}

export class MissingConformanceSuiteError extends Error {
  readonly language: string

  constructor(language: string) {
    super(`language ${language} has no conformance suite; a pack cannot register without one`)
    this.name = "MissingConformanceSuiteError"
    this.language = language
  }
}

function push(issues: ConformanceIssue[], check: ConformanceCheck, language: string, detail: string): void {
  issues.push({ check, language, detail })
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  const a = [...left].sort()
  const b = [...right].sort()
  return sameStrings(a, b)
}

function checkCatalog(input: PackConformanceInput, issues: ConformanceIssue[]): void {
  const { pack, descriptor } = input
  const language = descriptor.language
  if (pack.language !== language) push(issues, "catalog", language, `pack language is ${pack.language}`)
  if (pack.title !== descriptor.title) push(issues, "catalog", language, "title differs from the catalog")
  if (pack.version !== descriptor.version) push(issues, "catalog", language, "version differs from the catalog")
  if (pack.source !== descriptor.source) push(issues, "catalog", language, "source differs from the catalog")
  if (!sameStrings(pack.detection.extensions, descriptor.detection.extensions)) {
    push(issues, "catalog", language, "detection extensions differ from the catalog")
  }
  if (!sameStrings(pack.detection.manifests, descriptor.detection.manifests)) {
    push(issues, "catalog", language, "detection manifests differ from the catalog")
  }
  if (
    pack.parser.parse !== descriptor.parser.parse ||
    pack.parser.definitions !== descriptor.parser.definitions ||
    pack.parser.calls !== descriptor.parser.calls ||
    pack.parser.confidence !== descriptor.parser.confidence
  ) {
    push(issues, "catalog", language, "parser capabilities differ from the catalog")
  }
}

function checkDetection(descriptor: PackDescriptor, issues: ConformanceIssue[]): void {
  const language = descriptor.language
  const extensions = descriptor.detection.extensions
  const manifests = descriptor.detection.manifests

  if (extensions.length === 0) push(issues, "detection", language, "no extension can prove this language")
  if (manifests.length === 0) push(issues, "detection", language, "no manifest can prove this language")

  for (const extension of extensions) {
    if (!/^[a-z0-9]+$/.test(extension)) push(issues, "detection", language, `invalid extension: ${extension}`)
  }

  if (extensions.length > 0) {
    const byExtension = detectLanguages({ files: extensions.map((extension) => `conformance.${extension}`) })
    const languages = byExtension.languages.map((entry) => entry.language)
    if (!sameStrings(languages, [language])) {
      push(issues, "detection", language, `extensions detected [${languages.join(", ")}], expected [${language}]`)
    }
    for (const entry of byExtension.unsupported) {
      push(issues, "coverage", language, `extension probe produced unsupported coverage for ${entry.path}`)
    }
  }

  if (manifests.length > 0) {
    const byManifest = detectLanguages({ manifests })
    const languages = byManifest.languages.map((entry) => entry.language)
    if (!sameStrings(languages, [language])) {
      push(issues, "detection", language, `manifests detected [${languages.join(", ")}], expected [${language}]`)
    }
    for (const entry of byManifest.unsupported) {
      push(issues, "coverage", language, `manifest probe produced unsupported coverage for ${entry.path}`)
    }
  }
}

const CONFIDENCE_RANK = { none: 0, heuristic: 1, exact: 2 } as const

function checkParser(descriptor: PackDescriptor, issues: ConformanceIssue[]): void {
  const language = descriptor.language
  const capabilities = descriptor.detection.extensions.map((extension) => ({
    extension,
    capability: capabilityForExtension(extension),
  }))

  for (const entry of capabilities) {
    if (!entry.capability) {
      push(issues, "parser", language, `extension .${entry.extension} has no capability matrix entry`)
    }
  }

  const known = capabilities.flatMap((entry) => (entry.capability ? [entry.capability] : []))
  const parser = descriptor.parser
  const parse = known.some((entry) => entry.parse)
  const definitions = known.some((entry) => entry.definitions)
  const calls = known.some((entry) => entry.calls)
  const confidence = known.reduce<keyof typeof CONFIDENCE_RANK>(
    (best, entry) => (CONFIDENCE_RANK[entry.confidence] > CONFIDENCE_RANK[best] ? entry.confidence : best),
    "none",
  )

  if (parser.parse !== parse) push(issues, "parser", language, `parse declared ${parser.parse}, matrix ${parse}`)
  if (parser.definitions !== definitions) {
    push(issues, "parser", language, `definitions declared ${parser.definitions}, matrix ${definitions}`)
  }
  if (parser.calls !== calls) push(issues, "parser", language, `calls declared ${parser.calls}, matrix ${calls}`)
  if (parser.calls && !parser.definitions) {
    push(issues, "parser", language, "calls cannot be available without definitions")
  }
  if (parser.confidence !== confidence) {
    push(issues, "parser", language, `confidence declared ${parser.confidence}, matrix ${confidence}`)
  }
}

function checkAdapterDescriptor(
  language: string,
  adapter: PackAdapterDescriptor,
  descriptor: PackDescriptor,
  ids: Set<string>,
  issues: ConformanceIssue[],
): void {
  if (!adapter.id.trim()) push(issues, "adapters", language, "adapter id is empty")
  else if (ids.has(adapter.id)) push(issues, "adapters", language, `duplicate adapter id: ${adapter.id}`)
  else ids.add(adapter.id)

  if (adapter.extensions.length === 0) push(issues, "adapters", language, `adapter ${adapter.id} reads no extensions`)
  for (const extension of adapter.extensions) {
    if (!descriptor.detection.extensions.includes(extension)) {
      push(issues, "adapters", language, `adapter ${adapter.id} reads .${extension}, outside pack detection`)
    }
  }

  if (adapter.kind === "rule-scanner") {
    if (!sameSet(adapter.extensions, descriptor.detection.extensions)) {
      push(issues, "adapters", language, `adapter ${adapter.id} must cover every detection extension`)
    }
    return
  }

  const boundary = BOUNDARY_EXTENSIONS[language]
  if (!boundary) {
    push(issues, "adapters", language, `adapter ${adapter.id} claims trust-boundary support for an unadapted language`)
    return
  }
  if (!sameSet(adapter.extensions, [...boundary])) {
    push(issues, "adapters", language, `adapter ${adapter.id} extensions differ from the boundary adapter`)
  }
  for (const fixture of adapter.fixtures) {
    if (!fixture.ruleId.trim() || !fixture.bad.trim() || !fixture.good.trim()) {
      push(issues, "fixtures", language, `adapter ${adapter.id} has an incomplete fixture reference`)
    }
  }
}

function checkAdapters(descriptor: PackDescriptor, issues: ConformanceIssue[]): void {
  const language = descriptor.language
  if (descriptor.adapters.length === 0) {
    push(issues, "adapters", language, "no adapter reads this language")
    return
  }
  const ids = new Set<string>()
  const covered = new Set<string>()
  for (const adapter of descriptor.adapters) {
    checkAdapterDescriptor(language, adapter, descriptor, ids, issues)
    for (const extension of adapter.extensions) covered.add(extension)
  }
  for (const extension of descriptor.detection.extensions) {
    if (!covered.has(extension)) push(issues, "adapters", language, `extension .${extension} has no adapter`)
  }
}

function safeMatches(pack: LanguagePack, rule: LanguagePack["rules"][number], source: string): { matches: ReturnType<typeof rule.match> } | { error: string } {
  try {
    const matches = rule.match(source)
    return { matches }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

function checkRules(input: PackConformanceInput, issues: ConformanceIssue[]): Map<string, RuleFixture> {
  const { pack, descriptor } = input
  const language = descriptor.language
  const fixtures = new Map<string, RuleFixture>()

  if (descriptor.rules.length === 0) push(issues, "rules", language, "catalog declares no rules")
  if (pack.rules.length === 0) push(issues, "rules", language, "pack has no rules")
  if (pack.rules.length !== descriptor.rules.length) {
    push(issues, "rules", language, `pack has ${pack.rules.length} rules, catalog has ${descriptor.rules.length}`)
  }

  const seen = new Set<string>()
  for (const rule of pack.rules) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(rule.id)) {
      push(issues, "rules", language, `invalid rule id: ${rule.id}`)
    }
    if (seen.has(rule.id)) push(issues, "rules", language, `duplicate rule id: ${rule.id}`)
    seen.add(rule.id)
    if (!(FINDING_SEVERITIES as readonly string[]).includes(rule.severity)) {
      push(issues, "rules", language, `rule ${rule.id} has invalid severity: ${rule.severity}`)
    }
    if (!(FINDING_DETECTORS as readonly string[]).includes(rule.detector)) {
      push(issues, "rules", language, `rule ${rule.id} has invalid detector: ${rule.detector}`)
    }
    for (const [field, value] of [
      ["message", rule.message],
      ["source", rule.source],
      ["rationale", rule.rationale],
      ["fix", rule.fix],
      ["scope", rule.scope],
    ] as const) {
      if (!value.trim()) push(issues, "rules", language, `rule ${rule.id} has an empty ${field}`)
    }

    const fixture = rule.examples
    const key = ruleFixtureKey(language, packRuleId(language, rule.id))
    fixtures.set(key, fixture)
    if (!fixture || !fixture.bad.trim() || !fixture.good.trim()) {
      push(issues, "fixtures", language, `rule ${rule.id} has no non-empty bad/good fixture pair`)
      continue
    }
    if (fixture.bad === fixture.good) {
      push(issues, "fixtures", language, `rule ${rule.id} has identical bad/good fixtures`)
      continue
    }

    const bad = safeMatches(pack, rule, fixture.bad)
    if ("error" in bad) {
      push(issues, "fixtures", language, `rule ${rule.id} matcher threw on the bad fixture: ${bad.error}`)
    } else if (bad.matches.length === 0) {
      push(issues, "fixtures", language, `rule ${rule.id} matcher does not fire on the bad fixture`)
    } else {
      for (const match of bad.matches) {
        if (match.line < 1 || !match.evidence.trim()) {
          push(issues, "fixtures", language, `rule ${rule.id} produced an invalid match`)
        }
      }
    }

    const good = safeMatches(pack, rule, fixture.good)
    if ("error" in good) {
      push(issues, "fixtures", language, `rule ${rule.id} matcher threw on the good fixture: ${good.error}`)
    } else if (good.matches.length > 0) {
      push(issues, "fixtures", language, `rule ${rule.id} matcher fires on the good fixture`)
    }
  }

  const securityRules = pack.rules.filter((rule) => rule.security).map((rule) => rule.id).sort()
  const notes = pack.security.map((note) => note.rule).sort()
  if (!sameStrings(securityRules, notes)) {
    push(issues, "rules", language, `security notes [${notes.join(", ")}] do not match security rules [${securityRules.join(", ")}]`)
  }
  for (const note of pack.security) {
    if (!note.threat.trim()) push(issues, "rules", language, `security note ${note.rule} has an empty threat`)
    if (!note.control.trim()) push(issues, "rules", language, `security note ${note.rule} has an empty control`)
  }

  for (const rule of descriptor.rules) {
    const packed = pack.rules.find((entry) => entry.id === rule.id)
    if (!packed) {
      push(issues, "rules", language, `catalog rule ${rule.id} has no pack implementation`)
      continue
    }
    if (
      packed.version !== rule.version ||
      packed.severity !== rule.severity ||
      packed.detector !== rule.detector ||
      packed.scope !== rule.scope ||
      packed.security !== rule.security
    ) {
      push(issues, "rules", language, `catalog rule ${rule.id} metadata differs from the pack`)
    }
  }

  const auditRules = descriptor.rules.map((rule) => ({
    language,
    id: packRuleId(language, rule.id),
    version: rule.version,
    scope: rule.scope,
    detector: rule.detector,
    autofixable: false,
  }))
  for (const lintIssue of lintRuleRegistry(auditRules, fixtures)) {
    const check: ConformanceCheck =
      lintIssue.code === "missing-fixture" || lintIssue.code === "invalid-fixture" ? "fixtures" : "registry"
    push(issues, check, language, lintIssue.detail)
  }

  return fixtures
}

export const PACK_CONFORMANCE_SUITE: ConformanceSuite = {
  id: PACK_CONFORMANCE_SUITE_ID,
  version: PACK_CONFORMANCE_SUITE_VERSION,
  run(input: PackConformanceInput): ConformanceIssue[] {
    const issues: ConformanceIssue[] = []
    checkCatalog(input, issues)
    checkDetection(input.descriptor, issues)
    checkParser(input.descriptor, issues)
    checkAdapters(input.descriptor, issues)
    checkRules(input, issues)
    return issues
  },
}


export class ConformanceRegistry {
  private readonly suites = new Map<string, ConformanceSuite>()

  register(language: string, suite: ConformanceSuite): void {
    const id = language.trim().toLowerCase()
    if (!id) throw new Error("conformance suite requires a non-empty language")
    if (!suite.id.trim() || !suite.version.trim()) throw new Error(`conformance suite for ${id} has no id/version`)
    if (this.suites.has(id)) throw new Error(`duplicate conformance suite for language ${id}`)
    this.suites.set(id, suite)
  }

  has(language: string): boolean {
    return this.suites.has(language.trim().toLowerCase())
  }

  get(language: string): ConformanceSuite | undefined {
    return this.suites.get(language.trim().toLowerCase())
  }

  languages(): string[] {
    return [...this.suites.keys()].sort()
  }
}

/** The shipped suite is registered for every catalog language. */
export function defaultConformanceRegistry(): ConformanceRegistry {
  const registry = new ConformanceRegistry()
  for (const descriptor of PACK_CATALOG) registry.register(descriptor.language, PACK_CONFORMANCE_SUITE)
  return registry
}
