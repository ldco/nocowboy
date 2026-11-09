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
import { inPackage, isBuildScriptPath, isStackManifestPath, relativeToPackage } from "./manifest"
import { detectStacks, type StackDetectionInput } from "./detect"
import {
  MOBILE_STACK_IDS,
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
  // capabilities and CSP live in JSON, so a rule that cannot read them cannot
  // prove the boundary.
  "json",
  "json5",
  // Mobile stacks keep their defects in native artifacts, not only in code: an
  // Android manifest, a Gradle build and an iOS Info.plist are the files a
  // mobile rule must read. A config file a pack declares in
  // `detection.configFiles` is admitted even when its extension is not code.
  "xml",
  "plist",
  "gradle",
  // Slint's DSL is a source file, not configuration: the accessibility rules
  // read `TouchArea` directly.
  "slint",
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

/**
 * Whether a pack needs its manifest. A manifest is detection input, not source,
 * so the run adds it only for a pack whose rules declare a manifest input —
 * otherwise every pack would silently read `Cargo.toml` as if it were code.
 */
function readsManifests(pack: StackPack): boolean {
  return pack.rules.some((rule) => (rule.inputs ?? []).includes("manifest"))
}

/**
 * Whether a path is rule input for a pack, before any config-file exception: a
 * build script is source even though detection also reads it as a manifest (a
 * mobile rule checks release signing in `build.gradle`), a dependency manifest
 * is input only for a pack that declares it, everything else must be a source
 * or native-artifact path.
 */
function isPackInput(pack: StackPack, path: string): boolean {
  if (isBuildScriptPath(path)) return true
  if (isStackManifestPath(path)) return readsManifests(pack)
  return isStackSourcePath(path)
}

/**
 * Whether a pack may read a file: a code or native-artifact source path, a
 * build script, a manifest the pack declares — or a config file the pack itself
 * names in `detection.configFiles` (`capacitor.config.json` is JSON, not code,
 * but it is exactly the file that pack's rules must read).
 */
function packReads(pack: StackPack, packageRoot: string, path: string): boolean {
  if (pack.detection.configFiles.includes(relativeToPackage(packageRoot, path))) return true
  return isPackInput(pack, path)
}

function candidates(packageRoot: string, detection: StackDetectionInput, pack: StackPack): string[] {
  return detection.paths.filter((path) => inPackage(packageRoot, path) && packReads(pack, packageRoot, path))
}

function inScope(path: string, scope: ReadonlySet<string> | undefined): boolean {
  return scope === undefined || scope.has(path)
}

function sourceFiles(
  packageRoot: string,
  options: StackAuditOptions,
  pack: StackPack,
): StackSource[] {
  const scope = options.scopePaths ? new Set(options.scopePaths) : undefined
  if (options.files) {
    return options.files.filter(
      (file) => inPackage(packageRoot, file.path) && packReads(pack, packageRoot, file.path) && inScope(file.path, scope),
    )
  }
  const read = options.readFile
  if (!read) return []
  const out: StackSource[] = []
  for (const path of candidates(packageRoot, options.detection, pack)) {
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

const NATIVE_ARTIFACT = /\.(?:apk|aab|ipa)$/i

/** The first native build artifact under a package root, if the tree has one. */
function nativeArtifact(packageRoot: string, paths: readonly string[]): string | undefined {
  return paths.find((path) => inPackage(packageRoot, path) && NATIVE_ARTIFACT.test(path))
}

/**
 * Cover a mobile stack's native build honestly. A source audit cannot prove an
 * APK/AAB/IPA exists, let alone that it is signed with a release key, so an
 * absent artifact is an `unchecked` row — never silence that reads as clean.
 */
function nativeBuildCoverage(
  pack: StackPack,
  packageRoot: string,
  artifact: string | undefined,
): StackPackCoverage | undefined {
  if (!MOBILE_STACK_IDS.has(pack.id)) return undefined
  if (artifact) return undefined
  return {
    id: `${pack.id}-native-build`,
    title: `${pack.title} native build`,
    language: pack.language,
    frameworks: pack.frameworks,
    priority: pack.priority,
    packageRoot,
    status: "unchecked",
    files: 0,
    findings: 0,
    rules: [],
    ranRules: [],
    ruleHits: [],
    evidence: [],
    reason:
      "native build and store signing are manual attestation; no .apk/.aab/.ipa artifact is present in the tree",
  }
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
    const files = sourceFiles(stack.packageRoot, options, pack)
    const packFindings = scanStack(pack, files)
    findings.push(...packFindings)
    rules.push(...stackRuleDescriptors(pack))
    prompts.push({ id: pack.id, title: pack.title, ...pack.semantic })
    const ranRules = pack.rules.map((rule) => stackRuleId(pack.id, rule.id))
    const artifact = MOBILE_STACK_IDS.has(pack.id)
      ? nativeArtifact(stack.packageRoot, options.detection.paths)
      : undefined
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
      evidence: artifact ? [...stack.evidence, `native artifact ${artifact}`] : stack.evidence,
      ...(files.length === 0
        ? { reason: "stack detected but no source file falls under its rules' scope" }
        : {}),
    })
    const nativeBuild = nativeBuildCoverage(pack, stack.packageRoot, artifact)
    if (nativeBuild) coverage.push(nativeBuild)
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
