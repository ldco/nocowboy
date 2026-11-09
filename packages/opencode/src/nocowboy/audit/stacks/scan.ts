/**
 * Stack pack execution.
 *
 * `scanStack` turns a loaded pack into contract-valid `AuditFinding`s. It is
 * pure and used by conformance, so a corpus case is scanned exactly the way a
 * repository is. `runStackAudit` adds the registry: every detected stack is
 * loaded through the on-demand registry and every rule actually runs; a pack
 * that fails to load is an `unchecked` coverage row with its error, never a
 * silent clean. A detected framework without a pack is `unchecked` with its
 * name.
 *
 * The result carries the rule descriptors of the packs that ran, so a caller
 * with a mutable audit registry can register a P2 local pack's rules without a
 * core change.
 */

import { createFinding, dedupeFindings, type AuditFinding } from "../finding"
import type { AuditRule } from "../registry"
import type { StackCatalogEntry } from "./catalog"
import { inPackage, isStackManifestPath } from "./manifest"
import { detectStacks, type StackDetectionInput } from "./detect"
import {
  stackRuleId,
  type StackPack,
  type StackPackCoverage,
  type StackPromptSection,
  type StackRule,
  type StackRuleHit,
  type StackSource,
} from "./types"

/** A pack registry seam; the concrete class lives in `registry.ts`. */
export interface StackPackLookup {
  load(id: string): Promise<StackPack | undefined>
  catalog(): readonly StackCatalogEntry[]
  discoveryErrors?(): readonly { id: string; message: string }[]
}

const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mts",
  "cts",
  "mjs",
  "cjs",
  "svelte",
  "vue",
  "astro",
  "py",
  "go",
  "rs",
  "rb",
  "php",
  "java",
  "kt",
  "kts",
  "cs",
  "dart",
  "ex",
  "exs",
  // Framework configuration is part of a stack rule's surface: Tauri
  // capabilities and CSP live in JSON, and a rule that cannot read them
  // cannot prove the boundary.
  "json",
  "json5",
])

function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

/** Whether a path is source (code or framework configuration) a stack rule may read. */
export function isStackSourcePath(path: string): boolean {
  return CODE_EXTENSIONS.has(extensionOf(path))
}

/** Run every rule of a loaded pack over one file. */
export function scanStackFile(pack: StackPack, file: StackSource): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const rule of pack.rules) {
    for (const match of rule.match(file)) {
      findings.push(
        createFinding({
          language: pack.language,
          ruleId: stackRuleId(pack.id, rule.id),
          ruleVersion: rule.version,
          severity: rule.severity,
          confidence: "confirmed",
          detector: rule.detector,
          path: file.path,
          line: match.line,
          evidence: [match.evidence],
          repro: `scan ${file.path} with stack pack ${pack.id}/${rule.id}`,
          message: match.message ? `${rule.message}: ${match.message}` : rule.message,
          symbol: match.symbol,
        }),
      )
    }
  }
  return findings
}

/** Run every rule of a loaded pack over a file set. */
export function scanStack(pack: StackPack, files: readonly StackSource[]): AuditFinding[] {
  return dedupeFindings(files.flatMap((file) => scanStackFile(pack, file)))
}

/** Registry descriptors for a loaded pack, for a runtime registry. */
export function stackRuleDescriptors(pack: StackPack): AuditRule[] {
  return pack.rules.map((rule: StackRule) => ({
    language: pack.language,
    id: stackRuleId(pack.id, rule.id),
    version: rule.version,
    scope: rule.scope,
    detector: rule.detector,
    autofixable: false,
  }))
}

export interface StackAuditOptions {
  registry: StackPackLookup
  detection: StackDetectionInput
  /** Files already in memory (RISE/tests). */
  files?: readonly StackSource[]
  /** Reader for a root-based run; only files under a detected root are read. */
  readFile?: (path: string) => string | undefined
  /** Extra path scope for rule execution (a diff run scans only its targets). */
  scopePaths?: readonly string[]
}

export interface StackAuditResult {
  findings: AuditFinding[]
  detection: ReturnType<typeof detectStacks>
  coverage: StackPackCoverage[]
  /** Rules of every loaded pack, for a mutable run-local registry. */
  rules: AuditRule[]
  /** Semantic prompt recipes of every loaded pack. */
  prompts: StackPromptSection[]
}

function candidates(packageRoot: string, detection: StackDetectionInput): string[] {
  return detection.paths.filter(
    (path) => inPackage(packageRoot, path) && isStackSourcePath(path) && !isStackManifestPath(path),
  )
}

function inScope(path: string, scope: ReadonlySet<string> | undefined): boolean {
  return scope === undefined || scope.has(path)
}

function sourceFiles(
  packageRoot: string,
  options: StackAuditOptions,
): StackSource[] {
  const scope = options.scopePaths ? new Set(options.scopePaths) : undefined
  if (options.files) {
    return options.files.filter(
      (file) => inPackage(packageRoot, file.path) && isStackSourcePath(file.path) && inScope(file.path, scope),
    )
  }
  const read = options.readFile
  if (!read) return []
  const out: StackSource[] = []
  for (const path of candidates(packageRoot, options.detection)) {
    if (!inScope(path, scope)) continue
    const source = read(path)
    if (source !== undefined) out.push({ path, source })
  }
  return out
}

function collectRuleHits(findings: readonly AuditFinding[]): StackRuleHit[] {
  const byRule = new Map<string, { findings: number; evidence: string[] }>()
  for (const finding of findings) {
    const entry = byRule.get(finding.ruleId) ?? { findings: 0, evidence: [] }
    entry.findings++
    const evidence = finding.evidence[0]?.trim()
    if (evidence && entry.evidence.length < 3) entry.evidence.push(evidence)
    byRule.set(finding.ruleId, entry)
  }
  return [...byRule.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([ruleId, entry]) => ({ ruleId, findings: entry.findings, evidence: entry.evidence }))
}

/**
 * Detect, load and run every stack in the input. Declared-but-absent
 * frameworks become `unchecked` coverage rows with their framework name; a pack
 * load or conformance failure is an `unchecked` row with the error, never a
 * crash of the whole audit.
 */
export async function runStackAudit(options: StackAuditOptions): Promise<StackAuditResult> {
  const detection = detectStacks(options.detection, options.registry.catalog())
  const findings: AuditFinding[] = []
  const coverage: StackPackCoverage[] = []
  const rules: AuditRule[] = []
  const prompts: StackPromptSection[] = []

  for (const stack of detection.stacks) {
    let pack: StackPack | undefined
    try {
      pack = await options.registry.load(stack.id)
    } catch (error) {
      coverage.push({
        id: stack.id,
        title: stack.title,
        language: stack.language,
        frameworks: stack.frameworks,
        priority: stack.priority,
        packageRoot: stack.packageRoot,
        status: "unchecked",
        files: 0,
        findings: 0,
        rules: [],
        ranRules: [],
        ruleHits: [],
        evidence: stack.evidence,
        reason: `pack failed to load: ${error instanceof Error ? error.message : String(error)}`,
      })
      continue
    }
    if (!pack) {
      coverage.push({
        id: stack.id,
        title: stack.title,
        language: stack.language,
        frameworks: stack.frameworks,
        priority: stack.priority,
        packageRoot: stack.packageRoot,
        status: "unchecked",
        files: 0,
        findings: 0,
        rules: [],
        ranRules: [],
        ruleHits: [],
        evidence: stack.evidence,
        reason: "no pack registered for the detected stack",
      })
      continue
    }
    const files = sourceFiles(stack.packageRoot, options)
    const packFindings = scanStack(pack, files)
    findings.push(...packFindings)
    rules.push(...stackRuleDescriptors(pack))
    prompts.push({ id: pack.id, title: pack.title, ...pack.semantic })
    const ranRules = pack.rules.map((rule) => stackRuleId(pack.id, rule.id))
    coverage.push({
      id: stack.id,
      title: stack.title,
      language: stack.language,
      frameworks: stack.frameworks,
      priority: stack.priority,
      packageRoot: stack.packageRoot,
      status: files.length === 0 ? "empty" : "checked",
      files: files.length,
      findings: packFindings.length,
      rules: ranRules,
      ranRules: files.length === 0 ? [] : ranRules,
      ruleHits: collectRuleHits(packFindings),
      evidence: stack.evidence,
      ...(files.length === 0
        ? { reason: "stack detected but no source file falls under its rules' scope" }
        : {}),
    })
  }

  for (const entry of detection.unsupported) {
    coverage.push({
      id: entry.id,
      title: entry.title,
      language: "unknown",
      frameworks: [entry.framework],
      priority: entry.priority,
      packageRoot: entry.packageRoot,
      status: "unchecked",
      files: 0,
      findings: 0,
      rules: [],
      ranRules: [],
      ruleHits: [],
      evidence: entry.evidence,
      reason: `unsupported framework: ${entry.framework} (no StackPack)`,
    })
  }

  for (const error of options.registry.discoveryErrors?.() ?? []) {
    coverage.push({
      id: error.id,
      title: error.id,
      language: "unknown",
      frameworks: [error.id],
      priority: "P2",
      packageRoot: "",
      status: "unchecked",
      files: 0,
      findings: 0,
      rules: [],
      ranRules: [],
      ruleHits: [],
      evidence: [error.message],
      reason: `local stack pack failed to load: ${error.message}`,
    })
  }

  coverage.sort(
    (left, right) =>
      left.packageRoot.localeCompare(right.packageRoot) ||
      left.id.localeCompare(right.id) ||
      left.status.localeCompare(right.status),
  )

  return { findings: dedupeFindings(findings), detection, coverage, rules, prompts }
}
