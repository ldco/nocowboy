// The market ledger: which domains were measured and which failed.

import { buildDomainLedger, buildMarketSummary, readPreviousRun, type MarketSummary } from "../../market-report"
import type { DevopsAuditResult } from "../../rules/devops"
import type { PerfAuditResult } from "../../perf/index"
import type { AuditFinding } from "../../finding"
import type { AuditWorkflowResult } from "../../workflow"
import { marketDomains } from "../collect/market-rows"
import type { Adapters } from "./adapters"
import type { AuditReportData } from "../types/data"
import type { AdversarialSummary } from "../types/report"

/** Arguments for a market ledger run. */
type MarketArgs = {
  root: string
  version: string
  date: string
  workflow: AuditWorkflowResult
  confirmed: AuditFinding[]
  hypothesis: AuditFinding[]
  adapters: Adapters
  devops: DevopsAuditResult
  performance: PerfAuditResult
  requirements: AuditReportData["requirements"]
  adversarial: AdversarialSummary
  baselineIds: string[]
}

/** The measured domains, in the order the ledger appends rows. */
function domainsOf(args: MarketArgs) {
  const { workflow, adapters } = args
  return marketDomains({
    ...(workflow.ui ? { ui: workflow.ui } : {}),
    ...(workflow.design ? { design: workflow.design } : {}),
    ...(workflow.security ? { security: workflow.security } : {}),
    ...(workflow.legal ? { legal: workflow.legal } : {}),
    ...(adapters.api ? { api: adapters.api } : {}),
    ...(adapters.database ? { database: adapters.database } : {}),
    devops: args.devops,
    ...(adapters.deps ? { deps: adapters.deps } : {}),
    performance: args.performance,
    ...(workflow.codeQuality ? { codeQuality: workflow.codeQuality } : {}),
    failures: adapters.failures,
  })
}

/** The market ledger: which domains were measured, which failed. */
export function buildMarket(args: MarketArgs): MarketSummary | undefined {
  const { root, workflow, adapters } = args
  if (!adapters.mcp) return undefined
  const semantic = workflow.semantic
  const previous = readPreviousRun(root, args.date)
  return buildMarketSummary({
    version: args.version,
    date: args.date,
    layer: "project-audit",
    agentRan: semantic !== undefined,
    scanFindings: workflow.findings.length,
    confirmed: args.confirmed,
    hypothesis: args.hypothesis,
    domainFindings: adapters.extraFindings.length,
    filesInScope: workflow.targets.length,
    domains: buildDomainLedger(domainsOf(args)),
    profiles: adapters.profile?.ok ? adapters.profile.value.profiles : [],
    ...(adapters.profile && !adapters.profile.ok ? { profileFailure: adapters.profile.error } : {}),
    stacks: workflow.stacks.coverage,
    mcp: adapters.mcp,
    uncheckedZones: workflow.sections.unchecked.length,
    uncheckedRequirements: args.requirements?.unchecked ?? 0,
    unverifiedConfirmed: args.adversarial.unattested,
    knownFindingIds: new Set(args.baselineIds),
    ...(previous ? { previous } : {}),
    cost: {
      filesInScope: workflow.targets.length,
      agentCells: semantic?.coverage.checked.length ?? 0,
      agentCostUsd: semantic?.costUsd ?? 0,
      cacheHits: semantic?.cacheHits ?? 0,
    },
  })
}
