/**
 * End-to-end audit workflow: run the rules, dedupe, ratchet, report.
 *
 * `full` audits the whole scope; `diff` audits the changed files plus their
 * one-hop graph zone (`incremental.ts`). Both modes share one finding model, one
 * stable-id dedupe and one tracked baseline, so a language filter or a diff run
 * cannot invent a second ticket or hide a regression.
 *
 * Language coverage is part of the result, not a footnote: the report groups
 * findings by canonical language and names every detected language with no
 * registered rule. A run is never "clean" for a language it did not inspect.
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { buildAstGraph } from "../knowledge-graph/ast"
import { buildAuditContext } from "./context/build"
import { createFileSourceReader, listContextFiles } from "./context/reader"
import type { GraphSnapshot } from "../knowledge-graph/provider"
import {
  AUDIT_BASELINES,
  compareFindings,
  loadBaseline,
  mergeBaseline,
  saveBaseline,
  type AuditBaseline,
} from "./baseline"
import {
  AUDIT_BASELINE_NOTES_PATH,
  assertAnnotatedBaseline,
  loadBaselineNotes,
  loadBaselineNotesIfExists,
  recordBaselineUpdate,
  saveBaselineNotes,
  type BaselineNotes,
} from "./baseline-notes"
import { buildShrinkReport, renderShrinkReport, type ShrinkReport } from "./shrink-report"
import { LANGUAGE_CAPABILITIES, capabilityForExtension, isAuditScopePath, listAuditSourceFiles } from "./capability"
import {
  confidenceSections,
  gatingFindings,
  renderConfidenceSections,
  type ConfidenceSections,
  type UncheckedZone,
} from "./confidence"
import { dedupeFindings, type AuditFinding, type FindingSeverity } from "./finding"
import { buildGraphIndex, incrementalTargets } from "./incremental"
import { detectProjectLanguages, fileLanguage } from "./languages/detect"
import { createLanguagePackRegistry, scanSource } from "./languages/registry"
import type { LanguagePack } from "./languages/types"
import {
  coreRegistry,
  type AuditCoverage as RegistryAuditCoverage,
  type AuditRuleRegistry,
  type LanguageCoverage as RegistryLanguageCoverage,
} from "./registry"
import { evaluateRatchet, renderRatchetSummary, type RatchetResult } from "./ratchet"
import { buildPrecisionReport, scanCleanCorpus, containFindings, createRatchetGate, type PrecisionReport } from "./precision"
import { AUDIT_SEEN_PATH, AuditSeenState } from "./seen"
import { openWorkflowCache, parseWorkflowCacheMeta } from "./workflow-cache"
import { groupFindingsByLanguage, type LanguageGroup } from "./report"
import { runGraphAudit, type GraphAuditResult, type SelfReexportCoverage } from "./rules/graph"
import { isAssetCandidatePath, renderAssetSummary, runAssetAudit, type AssetAuditResult } from "./rules/assets/index"
import { buildCodeQualityReport, type CodeQualityReport } from "./rules/code-quality-report"
import { buildSecurityReport, renderSecuritySection, runSecurityAudit, type SecurityReport } from "./rules/security"
import { scanCodeQualityProject } from "./rules/code-quality"
import { runLegalAudit, type LegalAttestation, type LegalResult } from "./legal/scanner"
import { runDesignAudit, type DesignResult } from "./design"
import { runUiAudit, type UiAttestation, type UiResult } from "./ui/scanner"
import type { UiScreenshotArtifact } from "./ui/screenshots"
import type { UiSemanticAgent } from "./ui/semantic"
import {
  runNoCowboyProjectProfile,
  type NoCowboyProfileResult,
  type NoCowboyProjectOptions,
} from "./stacks/profiles/nocowboy"
import {
  runSemanticAudit,
  type SemanticAuditReport,
  type SemanticSubsystemInput,
} from "./semantic/pipeline"
import { openSemanticCache, type SemanticCache } from "./semantic/cache"
import { isSemanticScopePath } from "./semantic/slice"
import { buildRequirementsContext, requirementsForZone, type RequirementsContext } from "./requirements"
import {
  buildProjectProfile,
  cellId,
  profileRequirementInputs,
  routeAudit,
  type ProjectProfile,
  type RoutingCell,
} from "./routing"
import type { SemanticAgent } from "./semantic/runner"
import { runPuppetMasterAudit } from "./stacks/profiles/puppetmaster"
import { createStackPackRegistry, readStackDetectionInput, runStackAudit, type StackAuditResult } from "./stacks"
import { renderStackSummary } from "./stacks/report"
import { rustGuiDetected, rustGuiTargetMatrix, type RustGuiTargetRow } from "./stacks/packs/rust-gui"
import { inPackage } from "./stacks/manifest"
import type { StackPromptSection } from "./stacks/types"
import type { PuppetMasterAuditResult } from "./stacks/profiles/puppetmaster-types"
import type { PuppetMasterGateRunner } from "./stacks/profiles/puppetmaster-gates"

type AuditWorkflowMode = "full" | "diff"

/** Tracked baseline for the full workflow (graph rules + language packs). */
const AUDIT_WORKFLOW_BASELINE_PATH = AUDIT_BASELINES.workflow

export class AuditWorkflowError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AuditWorkflowError"
  }
}

interface SemanticOptions {
  agent: SemanticAgent
  maxSymbols?: number
  maxEdges?: number
  /** Hard cap on routed cells; cells past the cap are named unchecked. */
  maxCells?: number
  /**
   * Answer cache. `model` is the identity the answers are attributable to; a
   * cache without one is refused, because an unattributed answer cannot be
   * safely replayed. Omitted means no cache.
   */
  cache?: { model: string; path?: string; store?: SemanticCache }
}

interface AuditWorkflowOptions {
  root: string
  mode: AuditWorkflowMode
  /** Language label or extension (`python`, `py`, `typescript`, `ts`). */
  language?: string
  /** Diff-mode anchors; omitted reads the working tree from git. */
  changed?: readonly string[]
  /** Baseline file; defaults to the tracked `scripts/audit-workflow-baseline.json`. */
  baselinePath?: string
  /**
   * Accept the current findings as the new baseline. Only an unfiltered full
   * run may do this: a filtered or diff run sees a subset and would prune the
   * entries it did not look at.
   */
  updateBaseline?: boolean
  /** Why the growth is accepted; mandatory with `updateBaseline`. */
  updateReason?: string
  /** Accountable owner for the accepted ids; defaults to `defaults.owner`. */
  updateOwner?: string
  /** ISO expiry for the accepted ids; defaults to `defaults.expires`. */
  updateExpires?: string
  /** Notes store; defaults to `scripts/audit-baseline-notes.json` under `root`. */
  notesPath?: string
  includeGraph?: boolean
  includeLanguagePacks?: boolean
  /** Explicit audit scope; defaults to every source file under `root`. */
  files?: readonly string[]
  /** Seen-state file; omitted uses `.nocowboy/audit/seen.json`, `null` disables it. */
  seenPath?: string | null
  semantic?: SemanticOptions
  /**
   * Skip the clean-corpus precision measurement. Defaults to enabled: the
   * measurement is memoized and cheap, and it is what keeps a rule with a known
   * false positive out of the merge gate.
   */
  precision?: boolean
  /**
   * Merge-gate strictness (diff mode only): a changed file this run cannot
   * examine makes the run *incomplete* (exit 2) instead of silently clean. A
   * gate that reports "clean" for code it never looked at is the failure this
   * flag closes; plain `audit diff` keeps the informational behaviour.
   */
  failOnUncoveredChanged?: boolean
  /**
   * Lowest severity that blocks. Defaults to `info` (every new confirmed
   * finding blocks). The merge gate passes `error`: a rule that declares
   * `warning` must not stop a merge, or the severity field is decorative and a
   * true-but-minor finding is "fixed" by accepting it into the baseline.
   */
  blockingSeverity?: FindingSeverity
  /**
   * Run the code-quality domain pass (structure, reliability, types, tests,
   * documentation, cleanliness, per-language). Off by default so a merge gate
   * does not pay for a full-report-only pass; full reports turn it on.
   */
  codeQuality?: boolean
  /**
   * Run the web-security domain pass (OWASP ASVS 5.0 categories). Off by
   * default so a merge gate does not pay for a full-report-only pass; full
   * reports turn it on.
   */
  security?: boolean
  /**
   * Run the 152-ФЗ legal compliance pass (code/config checks plus lawyer/DPO
   * attestations). Off by default for the same reason as `codeQuality`: it is
   * a full-report pass, not a merge-gate cost.
   */
  legal?: boolean
  /**
   * Dated lawyer/DPO attestations for the legal manual controls. Without them
   * every control is reported `unchecked`.
   */
  legalAttestations?: readonly LegalAttestation[]
  /**
   * Run the design/styles pass (tokens, typography, colour/theme, components,
   * layout, CSS architecture, supplied screenshot artifacts). Off by default
   * for the same reason as `codeQuality`: it is a full-report pass, not a
   * merge-gate cost. A report that did not run it says so.
   */
  design?: boolean
  /**
   * Run the UI/UX and accessibility pass (WCAG 2.2 deterministic checks, the
   * injected semantic share, screenshots and manual attestations). Off by
   * default for the same reason as `legal`: it is a full-report pass.
   */
  ui?: boolean
  /** Attestations for the UI manual controls; every control is `unchecked` without them. */
  uiAttestations?: readonly UiAttestation[]
  /** Attached loading/empty/error screenshots; a missing artifact stays `unchecked`. */
  uiScreenshots?: readonly UiScreenshotArtifact[]
  /** Injected model seam for the UI semantic pass; omitted means `unchecked`. */
  uiSemanticAgent?: UiSemanticAgent
  /**
   * Persistent run cache. Omitted means no cache; `null` disables it
   * explicitly. The merge gate names the default path so repeated gate runs on
   * an unchanged tree skip the detector pass. A semantic pass and a baseline
   * update never use it.
   */
  cachePath?: string | null
  /**
   * Opt-in PuppetMaster 4 pass: static profile plus its native gates, joined
   * into this run. Off by default; the merge gate never sets it.
   */
  puppetmaster?: boolean
  /** Test/embedding seam for the PM4 gate runner. */
  puppetMasterRunner?: PuppetMasterGateRunner
  /**
   * Run the NoCowboy project profile (artifact composition + native gates).
   * Opt-in: only the full/release reports pay for the repository's own gates.
   * Tests inject a deterministic gate runner through the object form.
   */
  nocowboy?: boolean | Omit<NoCowboyProjectOptions, "root">
}

interface ReportLanguageCoverage {
  findings: AuditFinding[]
  groups: LanguageGroup[]
  coverage: RegistryAuditCoverage
  withRules: string[]
  withoutRules: string[]
}

export interface AuditWorkflowResult {
  mode: AuditWorkflowMode
  root: string
  findings: AuditFinding[]
  groups: LanguageGroup[]
  coverage: RegistryAuditCoverage
  withRules: string[]
  withoutRules: string[]
  targets: string[]
  changed: string[]
  graph?: { findings: number; stats: GraphAuditResult["stats"]; selfReexports: SelfReexportCoverage }
  semantic?: SemanticAuditReport
  /** ProjectProfile the run detected: modules, stacks, frameworks, infra, domains. */
  profile?: ProjectProfile
  /** Requirements extracted, mapped and scoped for this run. */
  requirements?: RequirementsContext
  /** Routing matrix: every applicable cell and whether it ran. */
  routing?: { cells: RoutingCell[]; ran: string[]; unchecked: string[] }
  /** Non-code asset scan: findings are already merged into `findings`. */
  assets?: AssetAuditResult
  /** Clean-corpus precision verdict; a contained rule cannot block. */
  precision: { ok: boolean; cases: number; false: number; downgraded: string[] }
  /** Code-quality categories and their findings (full reports only). */
  codeQuality?: CodeQualityReport
  /** Security categories, coverage, unchecked areas and attestations. */
  security?: SecurityReport
  /** 152-ФЗ legal section: code/config findings plus manual controls (full reports only). */
  legal?: LegalResult
  /** Design/styles section: findings plus the zone coverage ledger (full reports only). */
  design?: DesignResult
  /** UI/UX and accessibility section: deterministic, semantic and screenshots (full reports only). */
  ui?: UiResult
  /** PuppetMaster 4 profile result and findings, when the opt-in pass ran. */
  puppetMaster?: PuppetMasterAuditResult
  /** NoCowboy project profile: artifact composition and native gate outcomes. */
  nocowboy?: NoCowboyProfileResult
  /** Detected StackPacks, their executed rules and the unchecked framework holes. */
  stacks: StackAuditResult
  /** Rust GUI packaging status per target; present only when a Rust GUI stack was detected. */
  rustGui?: readonly RustGuiTargetRow[]
  /** Report sections: proven findings, guesses, and zones that were not examined. */
  sections: ConfidenceSections
  /**
   * Changed files the diff run could not examine (no rule for their language,
   * or outside the target set). Empty in full mode and unless the merge-gate
   * strictness flag is set.
   */
  uncoveredChanged: string[]
  ratchet: RatchetResult
  /** Baseline shrink report (full runs only). */
  shrink?: ShrinkReport
  baselineUpdated?: {
    path: string
    count: number
    /** Entries added by the union update. */
    added: number
    /** Entries kept although this scan did not report them. */
    preserved: number
  }
  seen?: { path: string; known: number; new: number }
  incomplete: boolean
  exitCode: number
  /** Present when the run was cacheable: whether the detector pass was skipped. */
  cache?: { path: string; hit: boolean }
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\.\//, "")
}

function normalizeAll(values: readonly string[]): string[] {
  const out: string[] = []
  for (const value of values) out.push(normalizePath(value))
  return out
}

function rawLanguage(label: string): string {
  return label.trim().toLowerCase() || "unknown"
}

/**
 * Canonical language for a label or extension. The registry is authoritative;
 * an extension the audit matrix knows but the registry does not (`ri` -> rust)
 * keeps its language id so coverage can name it, while a label nobody knows
 * (`cobol`) becomes `unknown` instead of pretending to be a language.
 */
export function canonicalizeLanguage(label: string, registry: AuditRuleRegistry = coreRegistry()): string {
  const raw = rawLanguage(label)
  const known = registry.language(raw)
  if (known) return known
  const capability =
    capabilityForExtension(raw) ??
    LANGUAGE_CAPABILITIES.find((entry) => entry.language.toLowerCase() === raw)
  if (!capability) return "unknown"
  const mapped = capability.language.toLowerCase() === "javascript" ? "typescript" : capability.language.toLowerCase()
  return registry.language(mapped) ?? mapped
}

function canonicalizeFindings(
  findings: readonly AuditFinding[],
  registry: AuditRuleRegistry,
): AuditFinding[] {
  return findings.map((finding) => {
    const language = canonicalizeLanguage(finding.language, registry)
    return language === finding.language ? finding : { ...finding, language }
  })
}

/**
 * Group findings by canonical language and report both sides of coverage: the
 * languages the registry can audit and the detected languages it cannot. The
 * stable ids are untouched; only the display language is normalized.
 */
export function buildReportCoverage(
  findings: readonly AuditFinding[],
  registry: AuditRuleRegistry = coreRegistry(),
  detectedWithoutRules: readonly string[] = [],
): ReportLanguageCoverage {
  const originalSources = new Map<string, Set<string>>()
  for (const finding of findings) {
    const canonical = canonicalizeLanguage(finding.language, registry)
    const sources = originalSources.get(canonical) ?? new Set<string>()
    sources.add(rawLanguage(finding.language))
    originalSources.set(canonical, sources)
  }

  const canonical = canonicalizeFindings(findings, registry)
  const groups = groupFindingsByLanguage(canonical)
  const withRules = registry.languagePackLanguages()
  const withoutRules = new Set<string>()
  for (const label of detectedWithoutRules) {
    const language = canonicalizeLanguage(label, registry)
    if (language !== "unknown" && !registry.hasLanguagePack(language)) withoutRules.add(language)
  }

  const languages: RegistryLanguageCoverage[] = []
  let unknownCount = 0
  for (const group of groups) {
    if (group.language === "unknown") {
      unknownCount = group.findings.length
      continue
    }
    const known = registry.hasLanguagePack(group.language)
    if (!known) withoutRules.add(group.language)
    languages.push({
      language: group.language,
      known,
      findings: group.findings.length,
      sources: [group.language],
    })
  }
  languages.sort((left, right) => left.language.localeCompare(right.language))
  const unknownSources = [...(originalSources.get("unknown") ?? new Set(["unknown"]))].sort()
  if (unknownCount > 0) {
    languages.push({ language: "unknown", known: false, findings: unknownCount, sources: unknownSources })
  }

  return {
    findings: canonical,
    groups,
    coverage: {
      languages,
      unknownLanguages: unknownCount > 0 ? unknownSources : [],
      findings: findings.length,
    },
    withRules,
    withoutRules: [...withoutRules].sort(),
  }
}

function gitOutput(root: string, args: readonly string[]): string {
  const result = Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd: root, stdout: "pipe", stderr: "ignore" })
  if (result.exitCode !== 0) return ""
  return new TextDecoder().decode(result.stdout)
}

/** Working-tree changes: tracked modifications plus untracked files. */
export function gitChangedFiles(root: string): string[] {
  const tracked = gitOutput(root, ["diff", "--name-only", "--diff-filter=ACMRT", "HEAD"])
  const untracked = gitOutput(root, ["ls-files", "--others", "--exclude-standard"])
  return [...new Set(normalizeAll(`${tracked}\n${untracked}`.split("\n").filter(Boolean)))].sort()
}

function changedList(value: readonly string[] | undefined, root: string, mode: AuditWorkflowMode): string[] {
  if (value) return [...new Set(normalizeAll(value).filter(Boolean))].sort()
  return mode === "diff" ? gitChangedFiles(root) : []
}

function readSource(root: string, path: string): string | undefined {
  try {
    return readFileSync(join(root, path), "utf-8")
  } catch {
    return undefined
  }
}

/** Prompt recipes of the detected stacks whose package contains the zone. */
function stackPromptsFor(files: readonly string[], stacks: StackAuditResult): StackPromptSection[] {
  const ids = new Set<string>()
  for (const detected of stacks.detection.stacks) {
    if (detected.packageRoot !== "" && !files.some((file) => inPackage(detected.packageRoot, file))) continue
    ids.add(detected.id)
  }
  const prompts: StackPromptSection[] = []
  const seen = new Set<string>()
  for (const prompt of stacks.prompts) {
    if (!ids.has(prompt.id) || seen.has(prompt.id)) continue
    seen.add(prompt.id)
    prompts.push(prompt)
  }
  return prompts
}

/**
 * Turn routed cells into agent inputs.
 *
 * One cell = one agent run. A cell carries its domain prompt, the StackPack
 * recipes of its module, the requirements mapped to its files and a bounded
 * source context. Context bundles are reused when two cells share a zone, so a
 * second domain does not pay twice for the same bytes.
 */
function routedSubsystems(input: {
  cells: readonly RoutingCell[]
  profile: ProjectProfile
  requirements: RequirementsContext
  packs: ReadonlyMap<string, LanguagePack | undefined>
  stacks: StackAuditResult
  reader: ReturnType<typeof createFileSourceReader>
  graph?: GraphSnapshot
  changed: readonly string[]
}): SemanticSubsystemInput[] {
  const modules = input.profile.modules.map((module) => ({ name: module.name, root: module.root }))
  const contexts = new Map<string, ReturnType<typeof buildAuditContext>>()
  const contextFor = (zone: readonly string[]): ReturnType<typeof buildAuditContext> => {
    const key = zone.join("\u0000")
    const cached = contexts.get(key)
    if (cached) return cached
    const bundle = buildAuditContext({
      subsystem: key.slice(0, 120),
      language: "unknown",
      zone,
      // A full audit has no "changed" subset: the whole zone is the change.
      // Passing an empty list would drop every source snippet and leave only
      // related config, which is exactly the context gap this layer exists for.
      ...(input.changed.length > 0 ? { changed: input.changed } : {}),
      reader: input.reader,
      ...(input.graph ? { graph: input.graph } : {}),
    })
    contexts.set(key, bundle)
    return bundle
  }
  return input.cells.map((cell) => {
    const zone = cell.paths.filter(isSemanticScopePath)
    const pack = input.packs.get(cell.language)
    return {
      name: cellId(cell),
      cell: cellId(cell),
      language: cell.language,
      domain: cell.domain,
      files: zone,
      ...(pack ? { pack } : {}),
      stacks: stackPromptsFor(zone, input.stacks),
      requirements: requirementsForZone(input.requirements, zone, modules),
      context: contextFor(zone),
    }
  })
}

/**
 * Zones the run did not examine. A semantic subsystem left unchecked names its
 * own reason; a detected language with no registered rule is a coverage hole
 * unless a semantic pass checked that language. The list is deduplicated by
 * `(subsystem, language)` so the two sources cannot render the same gap twice.
 */
function uncheckedZones(
  withoutRules: readonly string[],
  semantic: SemanticAuditReport | undefined,
  extra: readonly UncheckedZone[] = [],
): UncheckedZone[] {
  const zones: UncheckedZone[] = []
  const seen = new Set<string>()
  const add = (zone: UncheckedZone): void => {
    const key = `${zone.subsystem}\u0000${zone.language}`
    if (seen.has(key)) return
    seen.add(key)
    zones.push(zone)
  }
  const checkedLanguages = new Set<string>()
  if (semantic) {
    for (const entry of semantic.coverage.entries) {
      if (entry.status === "unchecked") {
        add({ subsystem: entry.subsystem, language: entry.language, reason: entry.reason || "not run" })
      } else {
        checkedLanguages.add(entry.language)
      }
    }
  }
  for (const language of withoutRules) {
    if (checkedLanguages.has(language)) continue
    add({ subsystem: language, language, reason: "no registered rule" })
  }
  for (const zone of extra) add(zone)
  return zones.sort((left, right) => left.subsystem.localeCompare(right.subsystem))
}

/**
 * Whether diff-mode actually examined `path`: it must be a target and its
 * language must have at least one registered rule. A targeted Rust file with no
 * Rust rule is not examined — the report must say so instead of passing.
 */
function examined(path: string, targets: readonly string[], registry: AuditRuleRegistry): boolean {
  if (!targets.includes(path)) return false
  const language = fileLanguage(path)?.language
  if (!language) return false
  return registry.hasLanguagePack(canonicalizeLanguage(language, registry))
}

/**
 * Execute one audit run. Findings are deduped by stable id before the ratchet;
 * a diff run narrows both the graph findings and the pack scans to the changed
 * files and their one-hop zone.
 */
export async function runAuditWorkflow(options: AuditWorkflowOptions): Promise<AuditWorkflowResult> {
  const registry = coreRegistry()
  const filterLanguage = options.language ? canonicalizeLanguage(options.language, registry) : undefined
  if (filterLanguage === "unknown") {
    throw new AuditWorkflowError(`unknown audit language: ${options.language}`)
  }

  const root = options.root
  const allFiles = normalizeAll(options.files ?? listAuditSourceFiles(root)).filter(Boolean)
  const changed = changedList(options.changed, root, options.mode)
  const baselinePath = options.baselinePath ?? join(root, AUDIT_WORKFLOW_BASELINE_PATH)

  // Stack packs run on every invocation, like the asset scan: they are cheap,
  // deterministic, and a cached source pass must not hide a changed framework
  // file. Detection reads the full path list; rule execution is scoped to the
  // changed files in a diff run so the gate never reports a pre-existing issue.
  const stackRegistry = createStackPackRegistry({ root })
  const stackDetection = readStackDetectionInput(root)
  const stacks = await runStackAudit({
    registry: stackRegistry,
    detection: stackDetection,
    readFile: (path) => readSource(root, path),
    ...(options.mode === "diff" ? { scopePaths: changed } : {}),
  })

  // A Rust GUI artifact is packaged per target; without a bundle, installer or
  // signing step for a target the report says `unchecked`, never clean.
  const rustGui = rustGuiDetected(stacks.coverage.map((entry) => entry.id))
    ? rustGuiTargetMatrix({ paths: stackDetection.paths, read: (path) => readSource(root, path) })
    : undefined

  // A semantic pass is non-deterministic and spends tokens, and a baseline
  // update is an explicit write: neither may be served from the cache. The
  // cache itself is opt-in — a caller that does not name a file pays nothing.
  const cachePath = options.cachePath
  const cacheEnabled = cachePath != null && !options.semantic && !options.updateBaseline
  const cache = cacheEnabled && cachePath
    ? openWorkflowCache({
        cachePath,
        root,
        baselinePath,
        config: {
          mode: options.mode,
          changed,
          ...(options.files ? { files: allFiles } : {}),
          ...(filterLanguage ? { filterLanguage } : {}),
          includeGraph: options.includeGraph !== false,
          includeLanguagePacks: options.includeLanguagePacks !== false,
          failOnUncoveredChanged: options.failOnUncoveredChanged === true,
        },
      })
    : undefined
  const cachedEntry = cache?.entry()
  const cachedMeta = cachedEntry ? parseWorkflowCacheMeta(cachedEntry) : undefined

  let profile: ProjectProfile | undefined
  let requirements: RequirementsContext | undefined
  let routingCells: RoutingCell[] | undefined
  const routingZones: UncheckedZone[] = []

  let computed: {
    targets: string[]
    selected: AuditFinding[]
    detectedWithoutRules: string[]
    graph?: { findings: number; stats: GraphAuditResult["stats"]; selfReexports: SelfReexportCoverage }
    semantic?: SemanticAuditReport
  }

  if (cachedEntry && cachedMeta) {
    // Warm run: the tree, the rules and the baseline are byte-identical to the
    // run that produced this entry, so its findings and target set are the
    // result a fresh scan would produce. The ratchet below still runs against
    // the current baseline.
    computed = {
      targets: cachedMeta.targets,
      selected: cachedEntry.findings,
      detectedWithoutRules: cachedMeta.detectedWithoutRules,
      ...(cachedMeta.graph ? { graph: cachedMeta.graph } : {}),
    }
  } else {
    const detected = detectProjectLanguages(root)
    const packs =
      options.includeLanguagePacks === false
        ? new Map()
        : new Map(
            (await createLanguagePackRegistry().loadDetected(detected.languages)).map((pack) => [pack.language, pack]),
          )
    const graphEnabled =
      options.includeGraph !== false &&
      (!filterLanguage || filterLanguage === "typescript" || filterLanguage === "any")
    const graphAudit = graphEnabled ? await runGraphAudit(root) : undefined
    let snapshot: GraphSnapshot | undefined = graphAudit?.snapshot
    if ((options.mode === "diff" || options.semantic) && !snapshot) {
      snapshot = await buildAstGraph(root, { files: allFiles })
    }

    let targets: string[]
    if (options.mode === "diff") {
      targets = snapshot ? incrementalTargets(changed, buildGraphIndex(snapshot), new Set(allFiles)) : []
    } else {
      targets = allFiles
    }
    if (filterLanguage) targets = targets.filter((file) => fileLanguage(file)?.language === filterLanguage)

    const findings: AuditFinding[] = []
    if (graphAudit) {
      const zone = new Set(targets)
      findings.push(
        ...(options.mode === "diff"
          ? graphAudit.findings.filter((finding) => zone.has(finding.path))
          : graphAudit.findings),
      )
    }

    for (const path of targets) {
      const language = fileLanguage(path)?.language
      if (!language || (filterLanguage && language !== filterLanguage)) continue
      const pack = packs.get(language)
      if (!pack) continue
      const source = readSource(root, path)
      if (source === undefined) continue
      findings.push(...scanSource(pack, path, source))
    }

    let semantic: SemanticAuditReport | undefined
    if (options.semantic) {
      const contextReader = createFileSourceReader(root)
      const projectPaths = listContextFiles(root)
      profile = buildProjectProfile({
        paths: projectPaths,
        stacks: stacks.detection.stacks,
        manifests: stackDetection.manifests,
      })
      const requirementInputs = profileRequirementInputs(profile)
      requirements = buildRequirementsContext({
        root,
        modules: requirementInputs.modules,
        stacks: requirementInputs.stacks,
        paths: projectPaths,
        audited: targets,
        ...(options.mode === "diff"
          ? { scope: [...new Set([...targets, ...changed])], includeDangling: false }
          : { includeDangling: true }),
      })
      const allCells = routeAudit(profile, targets)
      const maxCells =
        options.semantic.maxCells !== undefined && options.semantic.maxCells > 0
          ? options.semantic.maxCells
          : allCells.length
      const cells = allCells.slice(0, maxCells)
      const dropped = allCells.slice(maxCells)
      routingCells = allCells
      for (const cell of dropped) {
        routingZones.push({
          subsystem: cellId(cell),
          language: cell.language,
          reason: "cell budget exhausted; raise audit.semantic.max_cells or narrow the scope",
        })
      }
      const cache = options.semantic.cache
        ? (options.semantic.cache.store ??
          openSemanticCache({
            root,
            model: options.semantic.cache.model,
            ...(options.semantic.cache.path ? { path: options.semantic.cache.path } : {}),
          }))
        : undefined
      const subsystems = routedSubsystems({
        cells,
        profile,
        requirements,
        packs: new Map(packs),
        stacks,
        reader: contextReader,
        ...(snapshot ? { graph: snapshot } : {}),
        changed: options.mode === "diff" ? changed : [],
      })
      semantic = await runSemanticAudit({
        subsystems,
        agent: options.semantic.agent,
        ...(cache ? { cache } : {}),
        ...(snapshot ? { graph: snapshot } : {}),
        findings: dedupeFindings(findings),
        ...(options.semantic.maxSymbols !== undefined || options.semantic.maxEdges !== undefined
          ? { limits: { maxSymbols: options.semantic.maxSymbols, maxEdges: options.semantic.maxEdges } }
          : {}),
      })
      findings.push(...semantic.findings)
    }

    const deduped = dedupeFindings(findings)
    // The language filter is applied before the cache: a filtered run's
    // selected set is what this invocation can report, and the run key already
    // carries the filter.
    const selected = filterLanguage
      ? deduped.filter(
          (finding) =>
            finding.language === filterLanguage || (filterLanguage === "typescript" && finding.language === "any"),
        )
      : deduped

    computed = {
      targets,
      selected,
      detectedWithoutRules: detected.unsupported.map((entry) => entry.language),
      ...(graphAudit
        ? {
            graph: {
              findings: graphAudit.findings.length,
              stats: graphAudit.stats,
              selfReexports: graphAudit.selfReexports,
            },
          }
        : {}),
      ...(semantic ? { semantic } : {}),
    }

    cache?.store(selected, {
      targets,
      detectedWithoutRules: computed.detectedWithoutRules,
      ...(computed.graph ? { graph: computed.graph } : {}),
    })
    cache?.save()
  }

  // The asset scan runs outside the source cache: it is cheap, deterministic,
  // and a cached source pass must not hide a changed stylesheet or Dockerfile.
  const assetFiles =
    options.mode === "diff" ? changed.filter((path) => isAssetCandidatePath(path)) : undefined
  const assets = runAssetAudit({
    root,
    ...(assetFiles ? { files: assetFiles } : {}),
    ...(filterLanguage ? { language: filterLanguage } : {}),
  })
  // The NoCowboy project profile is opt-in (full/release reports): it composes
  // the harness artifact profiles and runs the repository's own gates. Its
  // findings join the run so a failing gate is a confirmed finding, not a note.
  const nocowboy =
    options.nocowboy === undefined || options.nocowboy === false
      ? undefined
      : await runNoCowboyProjectProfile({
          root,
          ...(typeof options.nocowboy === "object" ? options.nocowboy : {}),
        })
  // The PM4 pass is opt-in and runs outside the source cache, like assets: a
  // cached source pass must not hide a gate result. The merge gate never sets
  // `puppetmaster`, so it pays neither the tree walk nor a gate process.
  const puppetMaster = options.puppetmaster
    ? await runPuppetMasterAudit({
        root,
        runGates: true,
        ...(options.puppetMasterRunner ? { runner: options.puppetMasterRunner } : {}),
      })
    : undefined
  const stackFindings = filterLanguage
    ? stacks.findings.filter(
        (finding) =>
          finding.language === filterLanguage || (filterLanguage === "typescript" && finding.language === "any"),
      )
    : stacks.findings
  // A P2 local pack may declare a language the core catalogue does not know;
  // registering its rules in this run's registry keeps coverage honest without
  // a core change. A shipped rule is already present and is skipped.
  for (const rule of stacks.rules) {
    if (!registry.has(rule.language, rule.id)) registry.register(rule)
  }
  const selected = dedupeFindings([
    ...computed.selected,
    ...assets.findings,
    ...stackFindings,
    ...(nocowboy?.findings ?? []),
    ...(puppetMaster?.findings ?? []),
  ])
  const assetZones: UncheckedZone[] = []
  const stackZones: UncheckedZone[] = []
  for (const entry of assets.unchecked) {
    assetZones.push({
      subsystem: `asset:${entry.id}`,
      language: entry.language,
      reason: `${entry.reason} (${entry.files} file(s))`,
    })
  }
  for (const entry of stacks.coverage) {
    if (entry.status === "checked") continue
    stackZones.push({
      subsystem: `stack:${entry.id}`,
      language: entry.language,
      reason: entry.reason ?? entry.status,
    })
  }
  for (const entry of assets.types) {
    if (entry.status !== "unchecked") continue
    assetZones.push({
      subsystem: `asset:${entry.type}`,
      language: entry.language,
      reason: entry.reason ?? "not fully checked",
    })
  }

  const report = buildReportCoverage(selected, registry, computed.detectedWithoutRules)
  const precisionReport: PrecisionReport | undefined =
    options.precision === false ? undefined : buildPrecisionReport(await scanCleanCorpus())
  const contained = precisionReport ? containFindings(report.findings, precisionReport) : report.findings
  const legal: LegalResult | undefined = options.legal
    ? runLegalAudit(root, options.legalAttestations ? { attestations: options.legalAttestations } : {})
    : undefined
  // The design pass is a full-report pass like legal: it reads the tree outside
  // the source cache and never enters the merge gate. Its findings are a
  // separate section, so a design hypothesis cannot change the ratchet.
  const design: DesignResult | undefined = options.design ? runDesignAudit(root) : undefined
  const ui: UiResult | undefined = options.ui
    ? await runUiAudit(root, {
        ...(options.uiAttestations ? { attestations: options.uiAttestations } : {}),
        ...(options.uiScreenshots ? { screenshots: options.uiScreenshots } : {}),
        ...(options.uiSemanticAgent ? { semanticAgent: options.uiSemanticAgent } : {}),
      })
    : undefined
  let codeQuality: CodeQualityReport | undefined
  if (options.codeQuality) {
    const qualityScan = await scanCodeQualityProject(root, { files: computed.targets })
    const qualityFindings = precisionReport
      ? containFindings(qualityScan.findings, precisionReport)
      : qualityScan.findings
    codeQuality = buildCodeQualityReport(qualityFindings, {
      unchecked: qualityScan.unchecked,
      ...(precisionReport ? { precision: precisionReport } : {}),
    })
  }
  let security: SecurityReport | undefined
  if (options.security) {
    // The security pass reads the whole tree, not only the ratchet targets:
    // cloud/CI/config checks live outside the source-file scope.
    security = buildSecurityReport(runSecurityAudit(root))
  }
  const groups = groupFindingsByLanguage(contained)
  // Merge-gate coverage: every changed file the run could not examine is a hole.
  // "Clean" for code nobody scanned is exactly the false confidence a required
  // merge gate must not produce, so those runs are incomplete (exit 2).
  const uncoveredChanged =
    options.mode === "diff" && options.failOnUncoveredChanged
      ? changed.filter(
          (path) => isAuditScopePath(path) && existsSync(join(root, path)) && !examined(path, computed.targets, registry),
        )
      : []
  const semanticIncomplete = computed.semantic ? computed.semantic.coverage.unchecked.length > 0 : false
  const requirementIncomplete = requirements ? requirements.coverage.unchecked > 0 : false
  const incomplete =
    semanticIncomplete || requirementIncomplete || routingZones.length > 0 || uncoveredChanged.length > 0
  if (options.updateBaseline && (filterLanguage || options.mode === "diff")) {
    throw new AuditWorkflowError("--update-baseline requires an unfiltered full run")
  }
  let baseline: AuditBaseline = loadBaseline(baselinePath)
  /** The baseline this run was gated against; the shrink report describes it. */
  const acceptedBaseline = baseline
  const notesPath = options.notesPath ?? join(root, AUDIT_BASELINE_NOTES_PATH)
  let baselineUpdated: AuditWorkflowResult["baselineUpdated"]
  if (options.updateBaseline) {
    const reason = options.updateReason?.trim()
    if (!reason) {
      throw new AuditWorkflowError("--update-baseline requires --reason <text>; growth without a reason is refused")
    }
    // Union, never rewrite: a filtered tree (a linked worktree without ignored
    // sources) must not drop entries it cannot see. Removal is `audit baseline
    // --prune`, which the trunk authority guard protects. Only confirmed
    // findings enter the accepted set: baselining a hypothesis would later let
    // the same defect become "legacy" the moment the verifier confirms it.
    const merged = mergeBaseline(gatingFindings(contained), baseline)
    let notes: BaselineNotes
    try {
      notes = loadBaselineNotes(notesPath)
      // Annotate and validate before writing: an entry that cannot be
      // explained must not reach the tracked baseline.
      notes = recordBaselineUpdate(notes, {
        kind: "workflow",
        reason,
        ...(options.updateOwner ? { owner: options.updateOwner } : {}),
        ...(options.updateExpires ? { expires: options.updateExpires } : {}),
        added: merged.added.map((entry) => entry.id),
      })
      assertAnnotatedBaseline(merged.baseline, notes)
    } catch (error) {
      throw new AuditWorkflowError(error instanceof Error ? error.message : String(error))
    }
    baseline = saveBaseline(baselinePath, merged.baseline)
    saveBaselineNotes(notesPath, notes)
    baselineUpdated = {
      path: baselinePath,
      count: baseline.findings.length,
      added: merged.added.length,
      preserved: merged.preserved.length,
    }
  }
  // Diff mode compares only what it examined: an untouched baseline entry is
  // not "fixed" just because this run never scanned its file.
  const targetScope = options.mode === "diff" ? new Set(computed.targets) : undefined
  const ratchet = evaluateRatchet(contained, baseline, {
    incomplete,
    ...(options.blockingSeverity ? { minSeverity: options.blockingSeverity } : {}),
    ...(targetScope ? { inScope: (path: string) => targetScope.has(normalizePath(path)) } : {}),
    ...(precisionReport ? { blocks: createRatchetGate(precisionReport) } : {}),
  })

  const sections = confidenceSections(
    contained,
    uncheckedZones(report.withoutRules, computed.semantic, [...assetZones, ...stackZones, ...routingZones]),
  )
  let shrink: ShrinkReport | undefined
  if (options.mode === "full") {
    let notes: BaselineNotes | undefined
    try {
      notes = loadBaselineNotesIfExists(notesPath)
    } catch (error) {
      throw new AuditWorkflowError(`cannot read the audit baseline notes: ${error instanceof Error ? error.message : String(error)}`)
    }
    const shrinkComparison = options.updateBaseline
      ? compareFindings(contained, acceptedBaseline)
      : ratchet.comparison
    shrink = buildShrinkReport({
      kind: "workflow",
      baseline: acceptedBaseline,
      fixedIds: shrinkComparison.fixed,
      ...(notes ? { notes } : {}),
      ...(notes?.budget ? { budget: notes.budget } : {}),
    })
  }

  let seen: AuditWorkflowResult["seen"]
  if (options.seenPath !== null) {
    const seenPath = options.seenPath ?? join(root, AUDIT_SEEN_PATH)
    const state = AuditSeenState.load(seenPath)
    const delta = state.record(contained)
    state.save()
    seen = { path: seenPath, known: delta.known, new: delta.new }
  }

  return {
    mode: options.mode,
    root,
    findings: contained,
    groups,
    coverage: report.coverage,
    withRules: report.withRules,
    withoutRules: report.withoutRules,
    targets: computed.targets,
    changed,
    ...(computed.graph ? { graph: computed.graph } : {}),
    ...(computed.semantic ? { semantic: computed.semantic } : {}),
    ...(profile ? { profile } : {}),
    ...(requirements ? { requirements } : {}),
    ...(computed.semantic && routingCells
      ? {
          routing: {
            cells: routingCells,
            ran: computed.semantic.coverage.checked,
            unchecked: [...computed.semantic.coverage.unchecked, ...routingZones.map((zone) => zone.subsystem)],
          },
        }
      : {}),
    assets,
    ...(precisionReport
      ? {
          precision: {
            ok: precisionReport.ok,
            cases: precisionReport.cases,
            false: precisionReport.false,
            downgraded: precisionReport.downgraded,
          },
        }
      : {
          precision: { ok: true, cases: 0, false: 0, downgraded: [] },
        }),
    ...(codeQuality ? { codeQuality } : {}),
    ...(security ? { security } : {}),
    ...(legal ? { legal } : {}),
    ...(design ? { design } : {}),
    ...(ui ? { ui } : {}),
    ...(puppetMaster ? { puppetMaster } : {}),
    ...(nocowboy ? { nocowboy } : {}),
    stacks,
    ...(rustGui ? { rustGui } : {}),
    sections,
    uncoveredChanged,
    ratchet,
    ...(shrink ? { shrink } : {}),
    ...(baselineUpdated ? { baselineUpdated } : {}),
    ...(seen ? { seen } : {}),
    ...(cache ? { cache: { path: cache.path, hit: cachedEntry !== undefined && cachedMeta !== undefined } } : {}),
    incomplete,
    exitCode: ratchet.exitCode,
  }
}

/** Human-readable workflow output: mode, confidence sections, coverage, ratchet. */
export function renderWorkflowText(result: AuditWorkflowResult): string {
  const lines = [
    renderConfidenceSections(result.sections, {
      heading: `audit ${result.mode}: ${result.findings.length} finding(s) — ${result.sections.confirmed.length} confirmed, ${result.sections.hypothesis.length} hypothesis, ${result.sections.unchecked.length} unchecked zone(s), ${result.targets.length} target file(s)`,
      coverage: result.coverage,
      withRules: result.withRules,
      withoutRules: result.withoutRules,
    }),
  ]
  if (result.mode === "diff") lines.push(`changed: ${result.changed.length === 0 ? "none" : result.changed.join(", ")}`)
  if (result.uncoveredChanged.length > 0) {
    lines.push(`uncovered changed files (not audited): ${result.uncoveredChanged.join(", ")}`)
  }
  if (result.semantic) lines.push("", result.semantic.text)
  if (result.assets) lines.push("", renderAssetSummary(result.assets))
  if (result.stacks.coverage.length > 0) lines.push("", renderStackSummary(result.stacks.coverage))
  if (result.security) lines.push("", renderSecuritySection(result.security).join("\n"))
  lines.push("", renderRatchetSummary(result.ratchet))
  if (result.shrink) lines.push("", renderShrinkReport(result.shrink))
  if (result.baselineUpdated) {
    lines.push(
      `baseline updated: ${result.baselineUpdated.path} (${result.baselineUpdated.count} entries, ${result.baselineUpdated.added} added, ${result.baselineUpdated.preserved} preserved)`,
    )
  }
  if (result.seen) lines.push(`seen: ${result.seen.new} new, ${result.seen.known} already recorded`)
  if (!result.precision.ok || result.precision.downgraded.length > 0) {
    const detail = result.precision.ok ? "" : `, ${result.precision.false} false positive(s)`
    lines.push(
      `precision: ${result.precision.cases} clean-corpus case(s)${detail}${
        result.precision.downgraded.length > 0
          ? `, downgraded to hypothesis: ${result.precision.downgraded.join(", ")}`
          : ""
      }`,
    )
  }
  return lines.join("\n")
}
