// Assemble the data record the renderer reads, from the run inputs and sections.

import { runAuditWorkflow } from "../../workflow"
import type { ReleaseQualityGate } from "../../quality-gate"
import type { DevopsAuditResult } from "../../rules/devops"
import type { PerfAuditResult } from "../../perf/index"
import type { PuppetMasterAuditResult } from "../../stacks/profiles/puppetmaster-types"
import type { AuditFinding } from "../../finding"
import type { MarketSummary } from "../../market-report"
import { reproductionCommand } from "../paths"
import type { AuditReportData } from "../types/data"
import type { AuditReportOptions, ReleaseReportDeps } from "../types/options"
import type { AdversarialSummary } from "../types/report"
import type { Adapters } from "./adapters"
import type { Inputs } from "./inputs"

/** Everything the data record is assembled from. */
export type Assembly = Inputs & {
  options: AuditReportOptions
  deps: ReleaseReportDeps
  adapters: Adapters
  confirmed: AuditFinding[]
  hypothesis: AuditFinding[]
  adversarial: AdversarialSummary
  qualityGate: ReleaseQualityGate | undefined
  puppetMaster: PuppetMasterAuditResult | undefined
  devops: DevopsAuditResult
  performance: PerfAuditResult
  baselineIds: string[]
  marketLayer: boolean
  market: MarketSummary | undefined
  agent: AuditReportData["agent"]
  requirements: AuditReportData["requirements"]
  routing: AuditReportData["routing"]
}

/** Header fields and the scan sections every variant carries. */
type CoreData = Omit<
  AuditReportData,
  | "agent"
  | "requirements"
  | "routing"
  | "review"
  | "cost"
  | "command"
  | "sandbox"
  | "qualityGate"
  | "deps"
  | "devops"
  | "performance"
  | "puppetMaster"
>
type AnalysisData = Pick<AuditReportData, "agent" | "requirements" | "routing" | "review">
type TailData = Pick<
  AuditReportData,
  "cost" | "command" | "deps" | "devops" | "performance" | "puppetMaster" | "sandbox" | "qualityGate"
>

/** The graph section, only when the run produced one. */
function graphSection(workflow: Assembly["workflow"]) {
  if (!workflow.graph) return {}
  return {
    graph: {
      findings: workflow.graph.findings,
      files: workflow.graph.stats.files,
      structuredFiles: workflow.graph.stats.structuredFiles,
      selfReexports: workflow.graph.selfReexports,
    },
  }
}

/** Domain sections the workflow produced; absent keys stay absent. */
function sectionData(workflow: Assembly["workflow"]) {
  return {
    ...(workflow.codeQuality ? { codeQuality: workflow.codeQuality } : {}),
    ...(workflow.security ? { security: workflow.security } : {}),
    ...(workflow.legal ? { legal: workflow.legal } : {}),
    ...(workflow.design ? { design: workflow.design } : {}),
    ...(workflow.ui ? { ui: workflow.ui } : {}),
    ...(workflow.nocowboy ? { nocowboy: workflow.nocowboy } : {}),
    ...(workflow.stacks.coverage.length > 0 ? { stacks: workflow.stacks.coverage } : {}),
    ...(workflow.rustGui ? { rustGui: workflow.rustGui } : {}),
  }
}

/** Adapter- and market-provided sections. */
function adapterData(args: Assembly) {
  return {
    ...(args.adapters.api ? { api: args.adapters.api } : {}),
    ...(args.adapters.database ? { database: args.adapters.database } : {}),
    ...(args.adapters.mcp ? { mcp: args.adapters.mcp } : {}),
    ...(args.market ? { market: args.market } : {}),
    ...(args.marketLayer ? { baselineIds: args.baselineIds } : {}),
  }
}

function layerOf(variant: Assembly["variant"]): CoreData["layer"] {
  if (variant === "completion") return "completion-audit"
  if (variant === "release") return "release"
  return "project-audit"
}

function coreData(args: Assembly): CoreData {
  const { workflow, variant, detectors } = args
  return {
    variant,
    layer: layerOf(variant),
    version: args.version,
    date: args.date,
    mode: "full",
    ...(args.options.baselineRef ? { baselineRef: args.options.baselineRef } : {}),
    findings: args.confirmed.length + args.hypothesis.length,
    confirmed: args.confirmed,
    hypothesis: args.hypothesis,
    unchecked: workflow.sections.unchecked,
    ...graphSection(workflow),
    detectors,
    ...sectionData(workflow),
    ...adapterData(args),
    precision: args.precision,
    adversarial: args.adversarial,
  }
}

/** The measurements that describe how complete the run was. */
function analysisData(args: Assembly): AnalysisData {
  return {
    ...(args.agent ? { agent: args.agent } : {}),
    ...(args.requirements ? { requirements: args.requirements } : {}),
    ...(args.routing ? { routing: args.routing } : {}),
    ...(args.options.review ? { review: args.options.review } : {}),
  }
}

/** Cost, domain reports, the reproduce command and the artifact switch. */
function tailData(args: Assembly): TailData {
  const { workflow, detectors, options } = args
  const semantic = workflow.semantic
  return {
    cost: {
      targets: workflow.targets.length,
      ...(workflow.graph
        ? {
            graphFiles: workflow.graph.stats.files,
            structuredFiles: workflow.graph.stats.structuredFiles,
          }
        : {}),
      detectorFamilies: detectors.length,
      baselineEntries: detectors.reduce((sum, detector) => sum + detector.after, 0),
      precisionCases: args.precision.cases,
      findings: args.confirmed.length + args.hypothesis.length,
      agentCells: semantic?.coverage.checked.length ?? 0,
      agentCostUsd: semantic?.costUsd ?? 0,
      ...(semantic?.usage?.tokens !== undefined ? { agentTokens: semantic.usage.tokens } : {}),
      cacheHits: semantic?.cacheHits ?? 0,
    },
    ...(options.sandbox ? { sandbox: options.sandbox } : {}),
    ...(args.qualityGate ? { qualityGate: args.qualityGate } : {}),
    command:
      options.command?.trim() ||
      reproductionCommand(args.variant, args.version, args.date, options, args.attestations !== undefined),
    ...(args.adapters.deps ? { deps: args.adapters.deps } : {}),
    devops: args.devops,
    performance: args.performance,
    ...(args.puppetMaster ? { puppetMaster: args.puppetMaster } : {}),
  }
}

/** The full data record the renderer reads. */
export function assembleData(args: Assembly): AuditReportData {
  return { ...coreData(args), ...analysisData(args), ...tailData(args) }
}
