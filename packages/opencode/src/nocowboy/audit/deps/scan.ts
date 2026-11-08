/**
 * Dependency-audit orchestration and repository discovery.
 *
 * `runDependencyAudit` is the one entry point: it discovers inputs, parses
 * every lockfile/manifest, runs every check, dedupes by stable finding id and
 * produces the report (and an SBOM). A parser hole is carried in the report as
 * `unchecked`; no input can abort the run.
 *
 * Determinism: file discovery sorts directory entries, all checks are pure,
 * and the bundled snapshots are fixed data. No network request is made unless
 * `online.enabled === true`.
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { IGNORED_DIRS } from "../capability"
import { dedupeFindings, type AuditFinding } from "../finding"
import { compareFindings, loadBaseline } from "../baseline"
import {
  checkAdvisories,
  OFFLINE_ADVISORY_SNAPSHOT,
  type Advisory,
  type AdvisorySeverity,
  type AdvisorySnapshot,
} from "./advisories"
import { DEPS_BASELINE_PATH } from "./baseline"
import { checkDuplicates } from "./duplicates"
import { DEPS_RULE_IDS, dependencyFinding, packageEvidence } from "./findings"
import { checkLicenses, DEFAULT_LICENSE_POLICY, type LicensePolicy } from "./licenses"
import { checkOutdated, LATEST_VERSIONS_SNAPSHOT, type LatestVersions } from "./outdated"
import { fetchOnlineAdvisories, type OnlineAdvisoryOptions } from "./online"
import { checkPeerConflicts } from "./peers"
import { renderSbom, toCycloneDx } from "./sbom"
import { checkSupplyChain } from "./supply-chain"
import type { DepsAuditReport } from "./report"
import { checkUnused, collectImports } from "./unused"
import {
  isDependencyFile,
  isDockerfile,
  isWorkflowFile,
  parseDependencyFile,
  unsupportedLockfileFormat,
} from "./parsers/index"
import { parseDockerfileImages, parseWorkflowActions } from "./parsers/supply-chain"
import {
  mergeParsed,
  type AuditInputs,
  type Dependency,
  type SourceFile,
  type UncheckedDependencyInput,
} from "./types"

/** Hard cap on discovered files; a run never becomes unbounded. */
export const MAX_AUDIT_FILES = 20_000

const EXTRA_IGNORED = new Set([
  ".venv",
  "venv",
  ".yarn",
  "vendor",
  "obj",
  "bin",
  ".cache",
  "Pods",
])

const SOURCE_EXTENSIONS = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "rb"])

function basename(path: string): string {
  return path.split("/").pop() ?? path
}

function extension(path: string): string {
  const base = basename(path)
  const dot = base.lastIndexOf(".")
  return dot < 0 ? "" : base.slice(dot + 1).toLowerCase()
}

export interface DiscoverOptions {
  root: string
  /** Maximum files examined; defaults to `MAX_AUDIT_FILES`. */
  maxFiles?: number
}

/**
 * Walk the repository once and classify inputs. Directory entries are sorted so
 * two runs see the same files in the same order. Fixture directories are
 * excluded by the shared ignored-directory set.
 */
export function discoverAuditInputs(options: DiscoverOptions): AuditInputs {
  const root = options.root
  const limit = options.maxFiles ?? MAX_AUDIT_FILES
  const dependencyFiles: SourceFile[] = []
  const supplyChainFiles: SourceFile[] = []
  const sources: SourceFile[] = []
  const unchecked: UncheckedDependencyInput[] = []
  let examined = 0
  const walk = (dir: string, prefix: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (examined >= limit) return
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || EXTRA_IGNORED.has(entry.name)) continue
        walk(join(dir, entry.name), relative)
        continue
      }
      if (!entry.isFile()) continue
      const unsupported = unsupportedLockfileFormat(relative)
      if (unsupported) {
        unchecked.push({
          path: relative,
          format: unsupported,
          reason: "unsupported-format",
          detail: `no parser for ${basename(relative)}; dependency coverage is incomplete`,
        })
        continue
      }
      const dependency = isDependencyFile(relative)
      const supplyChain = isDockerfile(relative) || isWorkflowFile(relative)
      const source = SOURCE_EXTENSIONS.has(extension(relative))
      if (!dependency && !supplyChain && !source) continue
      examined += 1
      let content: string
      try {
        content = readFileSync(join(dir, entry.name), "utf-8")
      } catch {
        if (dependency) {
          dependencyFiles.push({ path: relative, content: "" })
        }
        continue
      }
      const file: SourceFile = { path: relative, content }
      if (dependency) dependencyFiles.push(file)
      else if (supplyChain) supplyChainFiles.push(file)
      else sources.push(file)
    }
  }
  walk(root, "")
  return { dependencies: dependencyFiles, supplyChain: supplyChainFiles, sources, unchecked }
}

export interface DepsAuditOptions {
  root: string
  /** Explicit dependency files; when supplied, filesystem discovery is skipped. */
  files?: readonly SourceFile[]
  /** Explicit Dockerfile/workflow files; defaults to discovered files, or none with `files`. */
  supplyChainFiles?: readonly SourceFile[]
  /** Explicit source files for unused checking; defaults to discovered files. */
  sourceFiles?: readonly SourceFile[]
  /** Override the bundled offline snapshot (tests, snapshot refresh). */
  advisories?: AdvisorySnapshot
  /** Override the latest-version snapshot. */
  latest?: LatestVersions
  licensePolicy?: LicensePolicy
  /** Enable the unused check; defaults to true when sources are available. */
  unused?: boolean
  /** Enable the peer check; defaults to true. */
  peers?: boolean
  /** Online lookup; disabled unless `enabled: true`. */
  online?: OnlineAdvisoryOptions & { enabled?: boolean }
  /**
   * Baseline file; defaults to `<root>/scripts/audit-deps-baseline.json`.
   * `null` disables the comparison for a one-off report.
   */
  baselinePath?: string | null
  /** Write the CycloneDX SBOM here; defaults to `<root>/deps.sbom.json` when `writeSbom` is true. */
  sbomPath?: string
  /** Write the SBOM; defaults to false for in-memory use. */
  writeSbom?: boolean
}

const ADVISORY_SEVERITY: Record<AdvisorySeverity, AuditFinding["severity"]> = {
  critical: "critical",
  high: "error",
  moderate: "warning",
  low: "info",
}

function advisoryFindings(advisories: readonly { dependency: Dependency; advisory: Advisory }[]): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const { dependency, advisory } of advisories) {
    const id = /^CVE-/i.test(advisory.id) ? `cve: ${advisory.id}` : `advisory: ${advisory.id}`
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.cve,
        severity: ADVISORY_SEVERITY[advisory.severity],
        path: dependency.path,
        line: dependency.line,
        symbol: dependency.name,
        message: `${dependency.ecosystem} dependency ${dependency.name}@${dependency.version} is affected by ${advisory.id} (${advisory.severity}): ${advisory.summary}`,
        evidence: [
          packageEvidence(dependency),
          id,
          `affected: ${advisory.affected}`,
          ...(advisory.fixed ? [`fixed: ${advisory.fixed}`] : []),
          ...(advisory.url ? [`url: ${advisory.url}`] : []),
        ],
      }),
    )
  }
  return findings
}

function uniqueUnchecked(entries: readonly UncheckedDependencyInput[]): UncheckedDependencyInput[] {
  const seen = new Set<string>()
  const out: UncheckedDependencyInput[] = []
  for (const entry of entries) {
    const key = `${entry.path}\u0000${entry.format}\u0000${entry.reason}\u0000${entry.detail ?? ""}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry)
  }
  return out.sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.format.localeCompare(right.format) ||
      left.reason.localeCompare(right.reason) ||
      (left.detail ?? "").localeCompare(right.detail ?? ""),
  )
}

function mergeSnapshots(offline: AdvisorySnapshot, online: AdvisorySnapshot): AdvisorySnapshot {
  return {
    schemaVersion: offline.schemaVersion,
    version: `${offline.version}+${online.version}`,
    generated: online.generated,
    source: "online",
    advisories: [...offline.advisories, ...online.advisories],
  }
}

function resolveInputs(options: DepsAuditOptions): AuditInputs {
  if (options.files) {
    return {
      dependencies: [...options.files],
      supplyChain: [...(options.supplyChainFiles ?? [])],
      sources: [...(options.sourceFiles ?? [])],
      unchecked: [],
    }
  }
  const discovered = discoverAuditInputs({ root: options.root })
  return {
    ...discovered,
    supplyChain: [...discovered.supplyChain, ...(options.supplyChainFiles ?? [])],
    sources: [...discovered.sources, ...(options.sourceFiles ?? [])],
  }
}

/**
 * Run the full dependency audit. Pure except for the optional SBOM write and
 * the explicit online lookup.
 */
export async function runDependencyAudit(options: DepsAuditOptions): Promise<DepsAuditReport> {
  const inputs = resolveInputs(options)
  const parsed = mergeParsed(inputs.dependencies.map(parseDependencyFile))
  const dependencies = parsed.dependencies

  let snapshot: AdvisorySnapshot = options.advisories ?? OFFLINE_ADVISORY_SNAPSHOT
  const unchecked: UncheckedDependencyInput[] = [...parsed.unchecked, ...inputs.unchecked]
  if (options.online?.enabled === true) {
    try {
      const online = await fetchOnlineAdvisories(dependencies, options.online)
      snapshot = mergeSnapshots(snapshot, online)
    } catch (error) {
      unchecked.push({
        path: "<online>",
        format: "osv",
        reason: "online-lookup-failed",
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const advisory = checkAdvisories(dependencies, snapshot)
  unchecked.push(...advisory.unchecked)
  const findings: AuditFinding[] = [...advisoryFindings(advisory.matches)]

  findings.push(...checkLicenses(dependencies, options.licensePolicy ?? DEFAULT_LICENSE_POLICY).findings)
  findings.push(...checkOutdated(dependencies, options.latest ?? LATEST_VERSIONS_SNAPSHOT).findings)

  const manifestRuntime = dependencies.filter(
    (dependency) => dependency.kind === "manifest" && dependency.direct && dependency.scope === "runtime",
  )
  if (options.unused !== false && inputs.sources.length > 0 && manifestRuntime.length > 0) {
    findings.push(...checkUnused(dependencies, collectImports(inputs.sources)))
  } else if (options.unused !== false && manifestRuntime.length > 0) {
    unchecked.push({
      path: "<unused>",
      format: "import-scan",
      reason: "no-sources",
      detail: "no source files were discovered; unused-dependency check skipped",
    })
  }

  if (options.peers !== false) findings.push(...checkPeerConflicts(parsed.peers, dependencies))
  findings.push(...checkDuplicates(dependencies))

  const images = inputs.supplyChain.filter((file) => isDockerfile(file.path)).flatMap(parseDockerfileImages)
  const actions = inputs.supplyChain.filter((file) => isWorkflowFile(file.path)).flatMap(parseWorkflowActions)
  findings.push(...checkSupplyChain(dependencies, images, actions).findings)

  const deduped = dedupeFindings(findings)
  const inventory = dependencies.some((dependency) => dependency.kind === "lockfile")
    ? dependencies.filter((dependency) => dependency.kind === "lockfile")
    : dependencies
  const sbom = toCycloneDx(inventory)
  if (options.sbomPath || options.writeSbom) {
    const path = options.sbomPath ?? join(options.root, "deps.sbom.json")
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, renderSbom(sbom), "utf-8")
  }

  const baseline =
    options.baselinePath === null
      ? undefined
      : compareFindings(deduped, loadBaseline(options.baselinePath ?? join(options.root, DEPS_BASELINE_PATH)))

  return {
    root: options.root,
    dependencies,
    findings: deduped,
    unchecked: uniqueUnchecked(unchecked),
    advisory: { version: snapshot.version, generated: snapshot.generated, source: snapshot.source },
    latestVersion: (options.latest ?? LATEST_VERSIONS_SNAPSHOT).version,
    sbom,
    ...(baseline ? { baseline } : {}),
  }
}

/** True when a hole is a parsing failure, not an expected unpinned range. */
export function hasParsingHoles(report: DepsAuditReport): boolean {
  return report.unchecked.some(
    (entry) =>
      entry.reason.startsWith("unparsable") ||
      entry.reason === "unsupported-format" ||
      entry.reason === "unsupported-lockfile" ||
      entry.reason === "binary-lockfile",
  )
}
