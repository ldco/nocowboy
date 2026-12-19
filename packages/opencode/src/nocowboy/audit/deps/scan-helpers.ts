/**
 * Helpers for `runDependencyAudit` orchestration.
 *
 * Split from `scan.ts` so the entry point stays a linear sequence of steps and
 * both files remain within the structure budget.
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { compareFindings, loadBaseline, type BaselineComparison } from "../baseline"
import type { AuditFinding } from "../finding"
import { OFFLINE_ADVISORY_SNAPSHOT, type AdvisorySnapshot } from "./advisories"
import { DEPS_BASELINE_PATH } from "./baseline"
import { fetchOnlineAdvisories, type OnlineAdvisoryOptions } from "./online"
import { renderSbom, type CycloneDxBom } from "./sbom"
import type { Dependency, SourceFile, UncheckedDependencyInput } from "./types"
import { checkUnused, collectImports } from "./unused"

function mergeSnapshots(offline: AdvisorySnapshot, online: AdvisorySnapshot): AdvisorySnapshot {
  return {
    schemaVersion: offline.schemaVersion,
    version: `${offline.version}+${online.version}`,
    generated: online.generated,
    source: "online",
    advisories: [...offline.advisories, ...online.advisories],
  }
}

export async function resolveSnapshot(
  options: { advisories?: AdvisorySnapshot; online?: OnlineAdvisoryOptions & { enabled?: boolean } },
  dependencies: readonly Dependency[],
  unchecked: UncheckedDependencyInput[],
): Promise<AdvisorySnapshot> {
  const initial = options.advisories ?? OFFLINE_ADVISORY_SNAPSHOT
  if (options.online?.enabled !== true) return initial
  try {
    const online = await fetchOnlineAdvisories(dependencies, options.online)
    return mergeSnapshots(initial, online)
  } catch (error) {
    unchecked.push({
      path: "<online>",
      format: "osv",
      reason: "online-lookup-failed",
      detail: error instanceof Error ? error.message : String(error),
    })
    return initial
  }
}

export function collectUnused(
  options: { unused?: boolean },
  dependencies: readonly Dependency[],
  sources: readonly SourceFile[],
  findings: AuditFinding[],
  unchecked: UncheckedDependencyInput[],
): void {
  const manifestRuntime = dependencies.filter(
    (dependency) => dependency.kind === "manifest" && dependency.direct && dependency.scope === "runtime",
  )
  if (options.unused === false || manifestRuntime.length === 0) return
  if (sources.length > 0) {
    findings.push(...checkUnused(dependencies, collectImports(sources)))
    return
  }
  unchecked.push({
    path: "<unused>",
    format: "import-scan",
    reason: "no-sources",
    detail: "no source files were discovered; unused-dependency check skipped",
  })
}

export function selectInventory(dependencies: readonly Dependency[]): readonly Dependency[] {
  const lockfile = dependencies.filter((dependency) => dependency.kind === "lockfile")
  return lockfile.length > 0 ? lockfile : dependencies
}

export function writeSbom(
  options: { root: string; sbomPath?: string; writeSbom?: boolean },
  sbom: CycloneDxBom,
): void {
  if (!options.sbomPath && !options.writeSbom) return
  const path = options.sbomPath ?? join(options.root, "deps.sbom.json")
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, renderSbom(sbom), "utf-8")
}

export function loadRunBaseline(
  options: { root: string; baselinePath?: string | null },
  findings: readonly AuditFinding[],
): BaselineComparison | undefined {
  if (options.baselinePath === null) return undefined
  const path = options.baselinePath ?? join(options.root, DEPS_BASELINE_PATH)
  return compareFindings(findings, loadBaseline(path))
}
