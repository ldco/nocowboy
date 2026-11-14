/**
 * RISE scan.
 *
 * `analyzeRiseFiles` is the pure, in-memory seam: it runs the shipping
 * detectors over a file set and the implemented artifact profiles, then builds
 * pillar and profile coverage. `runRiseAudit` adds the project-only checks
 * (graph, duplication, dependency, contract) that need a repository root.
 *
 * Honesty rules:
 *   - a pillar is `checked` only when at least one of its checks actually ran;
 *   - a check that cannot run (no manifest, no pack, in-memory-only mode) is
 *     named `unchecked` or omitted from `ranChecks`, never treated as a pass;
 *   - a profile scaffold is `unchecked`, and its `reason` is always printed.
 *
 * A finding may support more than one pillar (a god file breaks both E and
 * SOLID); the report counts it in each pillar it supports. That is explicit, not
 * a double count of defects: the finding id is stable and deduplicated.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { baseName, normalizePath, type SourceFile } from "../../contract/domain/source"
import { dedupeFindings, type AuditFinding } from "../../finding"
import { scanBoundaryFiles } from "../boundary"
import { scanCodeQualitySource } from "../code-quality"
import { scanStructureFiles } from "../structure-scan"
import { scanStructureProject } from "../structure-project"
import { STRUCTURE_RULE_IDS } from "../structure"
import { fileLanguage } from "../../languages/detect"
import { createLanguagePackRegistry, scanSource } from "../../languages/registry"
import { runGraphAudit } from "../graph"
import { detectDuplication } from "../duplication"
import { runDependencyAudit } from "../../deps/scan"
import { auditContractTree } from "../contract"
import { loadContractTree } from "../../contract/files"
import { RISE_PROFILES } from "../../stacks/profiles"
import { createStackPackRegistry, runStackAudit } from "../../stacks"
import type { ProfileScanResult } from "../../stacks/profiles/types"
import {
  bcAliasFindings,
  configAsDataFindings,
  isRiseSourcePath,
  layoutWasteFindings,
  nonIdempotentRetryFindings,
  undeclaredDependencyFindings,
} from "./detectors"
import { RISE_PILLARS, RISE_RULE_IDS } from "./catalog"
import type {
  RiseAnalysis,
  RiseCheck,
  RisePillarCoverage,
  RiseProfileCoverage,
} from "./types"
import { RISE_PILLAR_IDS } from "./types"

const PROJECT_RULES = {
  structure: [STRUCTURE_RULE_IDS.functionLength, STRUCTURE_RULE_IDS.cyclomaticComplexity] as const,
  graph: ["graph/import-cycles", "graph/layer-violations", "graph/dead-exports"] as const,
  duplication: ["duplication/normalized-ast"] as const,
  deps: ["deps/unused"] as const,
  contract: ["contract/tool-permission"] as const,
}

interface RiseAnalysisOptions {
  /** Findings produced by project-only checks, already filtered by rule id. */
  projectFindings?: readonly AuditFinding[]
  /** Rule ids the project-only checks executed. */
  projectRan?: readonly string[]
  /** Repository root; enables P2 local packs under `.nocowboy/audit/stacks/`. */
  root?: string
}

function sourceFiles(files: readonly SourceFile[]): SourceFile[] {
  return files
    .map((file) => ({ path: normalizePath(file.path), source: file.source }))
    .filter((file) => isRiseSourcePath(file.path))
}

function structureFiles(files: readonly SourceFile[]) {
  return files.map((file) => ({ path: file.path, source: file.source }))
}

async function languageFindings(files: readonly SourceFile[]): Promise<AuditFinding[]> {
  const languages = [
    ...new Set(
      files
        .map((file) => fileLanguage(file.path)?.language)
        .filter((language): language is string => typeof language === "string"),
    ),
  ].sort()
  if (languages.length === 0) return []
  const packs = await createLanguagePackRegistry().loadDetected(languages)
  const findings: AuditFinding[] = []
  for (const file of files) {
    const language = fileLanguage(file.path)?.language
    const pack = packs.find((candidate) => candidate.language === language)
    if (!pack) continue
    findings.push(...scanSource(pack, file.path, file.source))
  }
  return findings
}

function executedInMemory(files: readonly SourceFile[]): Set<string> {
  const executed = new Set<string>([
    RISE_RULE_IDS.configAsData,
    RISE_RULE_IDS.bcAlias,
    RISE_RULE_IDS.layoutWaste,
    RISE_RULE_IDS.nonIdempotentRetry,
    STRUCTURE_RULE_IDS.fileLength,
    "quality-ratchet/empty-catch-uncommented",
    "quality-ratchet/process-exit",
    "quality-ratchet/unawaited-async-call",
    "quality-ratchet/floating-promise",
    "quality-ratchet/as-any",
    "quality-ratchet/non-null-assertion",
    "quality-ratchet/raw-child-process",
    "code-quality/stale-todo",
    "code-quality/magic-number",
    "boundary/unvalidated-input",
  ])
  // The undeclared-dependency check cannot prove anything without a manifest.
  if (files.some((file) => baseName(file.path) === "package.json")) {
    executed.add(RISE_RULE_IDS.undeclaredDependency)
  }
  return executed
}

function ranChecksFor(files: readonly SourceFile[], projectRan: ReadonlySet<string>): Set<string> {
  const hasSources = files.some((file) => isRiseSourcePath(file.path))
  const executed = hasSources ? executedInMemory(files) : new Set<string>()
  const typescript = files.some((file) => fileLanguage(file.path)?.language === "typescript")
  if (typescript) {
    executed.add("language/typescript/ts-suppress-type-checking")
    executed.add("language/typescript/ts-hardcoded-secret")
  }
  for (const ruleId of projectRan) executed.add(ruleId)
  return executed
}

function pillarCoverage(findings: readonly AuditFinding[], ran: ReadonlySet<string>, files: number): RisePillarCoverage[] {
  return RISE_PILLARS.map((pillar) => {
    const ruleIds = new Set(pillar.checks.map((check) => check.ruleId))
    const ranChecks = pillar.checks.map((check) => check.ruleId).filter((ruleId) => ran.has(ruleId))
    const pillarFindings = findings.filter((finding) => ruleIds.has(finding.ruleId)).length
    const status: RisePillarCoverage["status"] =
      ranChecks.length > 0 ? "checked" : files === 0 ? "empty" : "unchecked"
    return {
      id: pillar.id,
      title: pillar.title,
      status,
      findings: pillarFindings,
      ranChecks,
      checks: pillar.checks.map((check) => check.ruleId),
      corpus: pillar.corpus,
      ...(status === "checked" ? {} : {
        reason:
          status === "empty"
            ? "no source file matched the pillar's scope"
            : `no check executed (project-only checks need a repository root: ${pillar.checks
                .filter((check) => !ran.has(check.ruleId))
                .map((check) => check.ruleId)
                .join(", ")})`,
      }),
    }
  })
}

function profileRun(result: ProfileScanResult): RiseProfileCoverage["status"] {
  return result.ranChecks.length > 0 ? "checked" : "unchecked"
}

/** What one artifact-profile pass produced, per profile. */
export interface ArtifactProfileAudit {
  findings: AuditFinding[]
  profiles: RiseProfileCoverage[]
}

/**
 * Artifact-profile pass only: detect every profile and run the implemented
 * ones. Split out of `analyzeRiseFiles` so a report can apply RISE per profile
 * (web, CLI/TUI, MCP, library, ...) without paying for the universal detectors,
 * the graph, duplication or the dependency pass a second time.
 *
 * A detected scaffold is `unchecked` with its reason; an undetected profile is
 * `empty`. Neither is ever a pass.
 */
export function analyzeArtifactProfiles(files: readonly SourceFile[]): ArtifactProfileAudit {
  const normalized = files.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const findings: AuditFinding[] = []
  const detections: Array<{ id: string; detected: boolean; files: number; findings: number; ranChecks: readonly string[] }> = []
  for (const profile of RISE_PROFILES) {
    const detection = profile.detect(normalized)
    if (!detection.detected || !profile.implemented) {
      detections.push({ id: profile.id, detected: detection.detected, files: 0, findings: 0, ranChecks: [] })
      continue
    }
    const result = profile.scan(normalized)
    findings.push(...result.findings)
    detections.push({
      id: profile.id,
      detected: true,
      files: result.files,
      findings: result.findings.length,
      ranChecks: result.ranChecks,
    })
  }
  return { findings, profiles: profileCoverage(RISE_PROFILES, detections) }
}

/**
 * Repository-level artifact-profile pass. Reads the same tree `runRiseAudit`
 * reads (including the extra extensions profiles and manifests need) and runs
 * only the profile adapters.
 */
export function runArtifactProfiles(root: string): ArtifactProfileAudit {
  const tree = loadContractTree(root, { extraExtensions: RISE_EXTRA_EXTENSIONS })
  return analyzeArtifactProfiles(tree.files)
}

function profileCoverage(
  profiles: ReadonlyArray<{ id: string; title: string; implemented: boolean; scaffoldReason?: string; checks: readonly { ruleId: string }[] }>,
  detections: ReadonlyArray<{ id: string; detected: boolean; files: number; findings: number; ranChecks: readonly string[] }>,
): RiseProfileCoverage[] {
  return profiles.map((profile) => {
    const detection = detections.find((entry) => entry.id === profile.id)
    const checks = profile.checks.map((check) => check.ruleId)
    if (!detection || !detection.detected) {
      return {
        id: profile.id as RiseProfileCoverage["id"],
        title: profile.title,
        status: "empty",
        files: 0,
        findings: 0,
        ranChecks: [],
        checks,
      }
    }
    const status = profileRun({
      files: detection.files,
      findings: [],
      ranChecks: detection.ranChecks,
    })
    return {
      id: profile.id as RiseProfileCoverage["id"],
      title: profile.title,
      status,
      files: detection.files,
      findings: detection.findings,
      ranChecks: detection.ranChecks,
      checks,
      ...(status === "unchecked" ? { reason: profile.scaffoldReason ?? "profile adapter did not run" } : {}),
    }
  })
}

/**
 * Analyze an in-memory file set. Runs every implemented universal check and
 * every implemented profile; profile scaffolds are detected and reported
 * `unchecked` rather than skipped.
 */
export async function analyzeRiseFiles(
  files: readonly SourceFile[],
  options: RiseAnalysisOptions = {},
): Promise<RiseAnalysis> {
  const normalized = files.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const sources = sourceFiles(normalized)
  const findings: AuditFinding[] = []
  findings.push(...scanStructureFiles(structureFiles(sources)).findings)
  for (const file of sources) findings.push(...scanCodeQualitySource(file.path, file.source))
  findings.push(...scanBoundaryFiles(sources).findings)
  findings.push(...(await languageFindings(sources)))
  findings.push(...configAsDataFindings(sources))
  findings.push(...bcAliasFindings(sources))
  findings.push(...layoutWasteFindings(normalized))
  findings.push(...nonIdempotentRetryFindings(sources))
  findings.push(...undeclaredDependencyFindings(normalized))

  const profileScan = analyzeArtifactProfiles(normalized)
  const profileFindings = profileScan.findings

  const stackRegistry = createStackPackRegistry(options.root ? { root: options.root } : {})
  const stacks = await runStackAudit({
    registry: stackRegistry,
    detection: { paths: normalized.map((file) => file.path), manifests: normalized },
    files: normalized,
  })
  findings.push(...stacks.findings)

  if (options.projectFindings) findings.push(...options.projectFindings)
  findings.push(...profileFindings)
  const unique = dedupeFindings(findings).sort(
    (left, right) => left.ruleId.localeCompare(right.ruleId) || left.path.localeCompare(right.path) || left.line - right.line,
  )

  const projectRan = new Set(options.projectRan ?? [])
  const ran = ranChecksFor(normalized, projectRan)
  const pillars = pillarCoverage(unique, ran, sources.length)
  return { findings: unique, pillars, profiles: profileScan.profiles, stacks: stacks.coverage, files: sources.length }
}

interface RiseAuditOptions {
  /** Explicit files, repository-relative; defaults to the contract-tree walk. */
  files?: readonly string[]
}

/** Extra extensions the project walker must read for profiles and manifests. */
const RISE_EXTRA_EXTENSIONS: readonly string[] = [
  "html",
  "htm",
  "svelte",
  "vue",
  "css",
  "json",
  "toml",
  "yaml",
  "yml",
  "ipynb",
  "conf",
  "lock",
]

function readSources(root: string, files: readonly string[]): SourceFile[] {
  const out: SourceFile[] = []
  for (const path of files) {
    try {
      out.push({ path: normalizePath(path), source: readFileSync(join(root, path), "utf-8") })
    } catch {
      // A file that disappears between walk and read is a coverage hole; the
      // audit never invents its content.
    }
  }
  return out
}

/**
 * Run the RISE domain over a repository. Project-only checks (graph,
 * duplication, unused dependency, contract permission) are appended and their
 * rule ids recorded, so the pillar coverage distinguishes "checked and clean"
 * from "not checked in this mode".
 */
export async function runRiseAudit(root: string, options: RiseAuditOptions = {}): Promise<RiseAnalysis> {
  const tree = loadContractTree(root, { extraExtensions: RISE_EXTRA_EXTENSIONS })
  const files = options.files
    ? tree.files.filter((file) => options.files?.includes(file.path) === true)
    : tree.files

  const projectFindings: AuditFinding[] = []
  const projectRan: string[] = []

  const graph = await runGraphAudit(root)
  const graphRules = new Set<string>(PROJECT_RULES.graph)
  for (const finding of graph.findings) {
    if (!graphRules.has(finding.ruleId)) continue
    projectFindings.push(finding)
    projectRan.push(finding.ruleId)
  }
  for (const ruleId of PROJECT_RULES.graph) projectRan.push(ruleId)

  const duplication = await detectDuplication({ root })
  projectFindings.push(...duplication.findings)
  for (const ruleId of PROJECT_RULES.duplication) projectRan.push(ruleId)

  const deps = await runDependencyAudit({ root, baselinePath: null })
  const depRules = new Set<string>(PROJECT_RULES.deps)
  for (const finding of deps.findings) {
    if (!depRules.has(finding.ruleId)) continue
    projectFindings.push(finding)
  }
  for (const ruleId of PROJECT_RULES.deps) projectRan.push(ruleId)

  const structure = await scanStructureProject(root)
  const structureRules = new Set<string>(PROJECT_RULES.structure)
  for (const finding of structure.findings) {
    if (!structureRules.has(finding.ruleId)) continue
    projectFindings.push(finding)
  }
  for (const ruleId of PROJECT_RULES.structure) projectRan.push(ruleId)

  const mcpDetected = RISE_PROFILES.find((profile) => profile.id === "mcp")?.detect(files)?.detected === true
  if (mcpDetected) {
    const contract = auditContractTree(tree, { allowlist: [], taskLinks: false })
    const contractRules = new Set<string>(PROJECT_RULES.contract)
    for (const finding of contract.findings) {
      if (!contractRules.has(finding.ruleId)) continue
      projectFindings.push(finding)
    }
    for (const ruleId of PROJECT_RULES.contract) projectRan.push(ruleId)
  }

  return analyzeRiseFiles(readSources(root, files.map((file) => file.path)), { projectFindings, projectRan, root })
}

export type { RiseCheck }
export { RISE_PILLAR_IDS }
