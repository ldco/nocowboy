/**
 * Devops domain entry point.
 *
 * Detection runs first, then every adapter, then the cross-service topology
 * checks. Coverage is one row per detected tool plus one row per unused
 * adapter, so the report shows both what was checked and what exists in the
 * codebase but cannot be checked. A detected tool with no adapter is emitted as
 * `unchecked` in the coverage table AND in the unsupported list — never as a
 * silent pass.
 */

import { dedupeFindings, type AuditFinding } from "../finding"
import { normalizePath } from "../contract/domain/source"
import type { CoverageEntry, SourceFile, UnsupportedSignal } from "../contract/domain/types"
import { analyzeTopology } from "./adapters/topology"
import { INFRA_ADAPTERS } from "./adapters"
import { detectInfraTools, isInfraPath } from "./detect"
import type { DetectedInfraTool, InfraAdapter, InfraFile } from "./types"

export interface InfraAnalysis {
  findings: AuditFinding[]
  coverage: {
    entries: CoverageEntry[]
    unsupported: UnsupportedSignal[]
    files: number
  }
  /** One row per detected tool (checked or unchecked). */
  tools: CoverageEntry[]
  detected: DetectedInfraTool[]
  unsupported: UnsupportedSignal[]
}

function countFindings(findings: readonly AuditFinding[], paths: readonly string[]): number {
  const set = new Set(paths)
  return findings.filter((finding) => set.has(finding.path)).length
}

/**
 * Analyze an in-memory file set. The test and conformance seam.
 *
 * `adapters` is injectable so conformance can run an adapter alone against its
 * own corpus without the topology pass or the other adapters.
 */
export function analyzeInfraFiles(
  files: readonly InfraFile[],
  adapters: readonly InfraAdapter[] = INFRA_ADAPTERS,
): InfraAnalysis {
  const normalized: InfraFile[] = files.map((file) => ({ path: normalizePath(file.path), source: file.source }))
  const detected = detectInfraTools(normalized)
  const adapterById = new Map(adapters.map((adapter) => [adapter.id, adapter]))
  const findings: AuditFinding[] = []
  const adapterEntries: CoverageEntry[] = []
  const adapterMatched = new Map<string, number>()

  for (const adapter of adapters) {
    const matched = normalized.filter((file) => adapter.matches(file))
    adapterMatched.set(adapter.id, matched.length)
    if (matched.length === 0) {
      adapterEntries.push({ id: adapter.id, title: adapter.title, status: "empty", files: 0, findings: 0 })
      continue
    }
    findings.push(...adapter.analyze(normalized))
  }

  findings.push(...analyzeTopology(normalized, detected))
  const deduped = dedupeFindings(findings)

  const toolEntries: CoverageEntry[] = []
  const unsupported: UnsupportedSignal[] = []
  const usedAdapters = new Set<string>()
  for (const tool of detected) {
    const adapter = tool.adapter ? adapterById.get(tool.adapter) : undefined
    if (adapter) usedAdapters.add(adapter.id)
    if (!adapter) {
      toolEntries.push({
        id: tool.id,
        title: tool.title,
        status: "unchecked",
        files: tool.files.length,
        findings: 0,
        reason: "detected tool with no devops adapter",
      })
      unsupported.push({
        id: tool.id,
        reason: "detected tool with no devops adapter",
        files: tool.files.length,
        examples: tool.files.slice(0, 3),
      })
      continue
    }
    if ((adapterMatched.get(adapter.id) ?? 0) === 0) {
      toolEntries.push({
        id: tool.id,
        title: tool.title,
        status: "unchecked",
        files: tool.files.length,
        findings: 0,
        reason: `adapter ${adapter.id} matched no file`,
      })
      unsupported.push({
        id: tool.id,
        reason: `adapter ${adapter.id} matched no file`,
        files: tool.files.length,
        examples: tool.files.slice(0, 3),
      })
      continue
    }
    toolEntries.push({
      id: tool.id,
      title: tool.title,
      status: "checked",
      files: tool.files.length,
      findings: countFindings(deduped, tool.files),
    })
  }

  const unusedAdapters = adapterEntries.filter((entry) => !usedAdapters.has(entry.id))
  const topologyFindings = deduped.filter((finding) => finding.ruleId.startsWith("devops/topology/"))
  const dataStoreDetected = detected.some((tool) => tool.category === "datastore")
  const topologyEntry: CoverageEntry = {
    id: "topology",
    title: "cross-service topology",
    status: dataStoreDetected || topologyFindings.length > 0 ? "checked" : "empty",
    files: 0,
    findings: topologyFindings.length,
  }

  const entries = [...toolEntries, ...unusedAdapters.map((entry) => ({ ...entry })), topologyEntry].sort((left, right) =>
    left.id.localeCompare(right.id),
  )

  // Count only files the devops domain actually inspected. A generic JSON/YAML
  // file that happened to be read (a report sidecar, a package manifest) is not
  // devops coverage, and counting it would make the report depend on files the
  // audit itself wrote in a previous run.
  const inspected = new Set<string>()
  for (const file of normalized) if (isInfraPath(file.path)) inspected.add(file.path)
  for (const adapter of adapters) {
    for (const file of normalized) if (adapter.matches(file)) inspected.add(file.path)
  }
  for (const tool of detected) for (const path of tool.files) inspected.add(path)

  return {
    findings: deduped,
    coverage: { entries, unsupported: [...unsupported], files: inspected.size },
    tools: toolEntries.sort((left, right) => left.id.localeCompare(right.id)),
    detected,
    unsupported,
  }
}

export { detectInfraTools, INFRA_TOOLS, isInfraPath, INFRA_TEXT_BASENAMES } from "./detect"
export { INFRA_ADAPTERS } from "./adapters"
export { InfraAdapterRegistry, shippedInfraRegistry, runShippedInfraConformance } from "./registry"
export { runInfraConformance, InfraConformanceError } from "./conformance"
export { probeValidators, renderValidatorLine, type ValidatorOutcome } from "./validators"
export type { DetectedInfraTool, InfraAdapter, InfraCategory, InfraFile } from "./types"
