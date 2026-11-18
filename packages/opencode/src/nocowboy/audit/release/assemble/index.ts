/**
 * Run the project audit and build (and by default write) a report. Both variants
 * share this builder and `renderAuditReport`; only the header, the default path
 * and the sidecar default differ.
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { AUDIT_BASELINES, loadBaseline } from "../../baseline"
import { buildSelfAuditGate } from "../../quality-gate"
import { type AuditFinding } from "../../finding"
import { runDevopsAudit } from "../../rules/devops"
import { runPerfAudit } from "../../perf/index"
import { runPuppetMasterAudit } from "../../stacks/profiles/puppetmaster"
import type { PuppetMasterAuditResult } from "../../stacks/profiles/puppetmaster-types"
import { verifyAttested } from "../collect/verify"
import { workflowArtifacts } from "../collect/artifacts"
import { renderAuditReport } from "../render"
import { completionReportPath, fullReportPath, releaseReportPath, reproductionCommand, writeSidecars } from "../paths"
import type { AuditReportData, AuditReportResult } from "../types/data"
import type { AuditReportOptions, ReleaseReportDeps, ReleaseReportOptions } from "../types/options"
import { collectAdapters } from "./adapters"
import { assembleData, type Assembly } from "./assemble"
import { resolveInputs, type Inputs } from "./inputs"
import { buildMarket } from "./market"
import { agentSummary, requirementsSummary, routingSummary } from "./summaries"

/** Write the markdown and, unless disabled, the sidecars. */
function writeArtifact(
  data: AuditReportData,
  markdown: string,
  options: AuditReportOptions,
  root: string,
): { path: string; sidecars?: ReturnType<typeof writeSidecars> } {
  const variant = data.variant
  const path =
    options.output ??
    (variant === "release"
      ? releaseReportPath(root, data.version)
      : variant === "completion"
        ? completionReportPath(root, data.date)
        : fullReportPath(root, data.date))
  if (options.write === false) return { path }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, markdown, "utf-8")
  if (options.sidecars ?? variant === "full") return { path, sidecars: writeSidecars(data, path) }
  return { path }
}

/** The puppet-master measurement, unless the caller already supplied one. */
async function resolvePuppetMaster(options: AuditReportOptions, inputs: Inputs, deps: ReleaseReportDeps) {
  if (options.puppetMaster) return options.puppetMaster
  if (inputs.workflow.puppetMaster) return inputs.workflow.puppetMaster
  if (!options.puppetmaster) return undefined
  const run =
    deps.runPuppetMaster ?? ((input: { root: string; runGates: boolean }) => runPuppetMasterAudit(input))
  return run({ root: inputs.root, runGates: true })
}

/** Independent verdicts; `requireVerdicts` turns a missing one into a hard error. */
async function resolveAdversarial(options: AuditReportOptions, inputs: Inputs) {
  const adversarial = await verifyAttested(
    inputs.workflow.findings,
    inputs.workflow.sections.confirmed,
    inputs.attestations,
  )
  if (options.requireVerdicts && adversarial.missing.length > 0) {
    const where = inputs.defaultAttestationPath
      ? `record them in ${inputs.defaultAttestationPath}`
      : "pass --attestations <file>"
    throw new Error(
      `audit release-report: ${adversarial.missing.length} confirmed finding(s) have no independent verdict; ${where}`,
    )
  }
  return adversarial
}

/**
 * The audit's own quality measurement. It runs the deterministic corpora, so it
 * is a real self-audit rather than a reported constant.
 */
async function resolveQualityGate(deps: ReleaseReportDeps, inputs: Inputs) {
  if (deps.qualityGate)
    return deps.qualityGate({
      root: inputs.root,
      confirmedFindings: inputs.workflow.sections.confirmed,
    })
  return buildSelfAuditGate({
    root: inputs.root,
    confirmedFindings: inputs.workflow.sections.confirmed,
    artifacts: workflowArtifacts(inputs.workflow),
  })
}

/** Known finding ids from the workflow baseline; empty outside a full run. */
function marketBaselineIds(root: string, marketLayer: boolean): string[] {
  if (!marketLayer) return []
  return loadBaseline(join(root, AUDIT_BASELINES.workflow))
    .findings.map((entry) => entry.id)
    .sort()
}

export async function buildAuditReport(
  options: AuditReportOptions,
  deps: ReleaseReportDeps = {},
): Promise<AuditReportResult> {
  const variant = options.variant ?? "release"
  const inputs = await resolveInputs(options, deps, variant)
  const marketLayer = variant === "full"
  const adapters = await collectAdapters(options, inputs.root, marketLayer, inputs.workflow)
  const confirmed = inputs.workflow.sections.confirmed.concat(
    adapters.extraFindings.filter((finding) => finding.confidence === "confirmed"),
  )
  const hypothesis = inputs.workflow.sections.hypothesis.concat(
    adapters.extraFindings.filter((finding) => finding.confidence === "hypothesis"),
  )
  const puppetMaster = await resolvePuppetMaster(options, inputs, deps)
  const adversarial = await resolveAdversarial(options, inputs)
  const qualityGate = await resolveQualityGate(deps, inputs)
  const requirements = requirementsSummary(inputs.workflow)
  const baselineIds = marketBaselineIds(inputs.root, marketLayer)
  const devops = options.devops ?? runDevopsAudit(inputs.root)
  const performance = options.performance ?? runPerfAudit(inputs.root)
  const market = marketLayer
    ? buildMarket({
        root: inputs.root,
        version: inputs.version,
        date: inputs.date,
        workflow: inputs.workflow,
        confirmed,
        hypothesis,
        adapters,
        devops,
        performance,
        requirements,
        adversarial,
        baselineIds,
      })
    : undefined
  const args: Assembly = {
    ...inputs,
    options,
    deps,
    adapters,
    confirmed,
    hypothesis,
    adversarial,
    qualityGate,
    puppetMaster,
    devops,
    performance,
    baselineIds,
    marketLayer,
    market,
    agent: agentSummary(inputs.workflow),
    requirements,
    routing: routingSummary(inputs.workflow),
  }
  const data = assembleData(args)
  const markdown = renderAuditReport(data)
  const written = writeArtifact(data, markdown, options, inputs.root)
  return {
    ...data,
    path: written.path,
    markdown,
    ...(written.sidecars ? { sidecars: written.sidecars } : {}),
  }
}

/** Release artifact: `docs/releases/<version>-audit.md`. */
export async function buildReleaseReport(
  options: ReleaseReportOptions,
  deps: ReleaseReportDeps = {},
): Promise<AuditReportResult> {
  return buildAuditReport({ ...options, variant: "release" }, deps)
}
