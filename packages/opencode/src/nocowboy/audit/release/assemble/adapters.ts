// The domain audits a full project report adds to the workflow scan.

import { dedupeFindings, type AuditFinding } from "../../finding"
import { compareCodepoints } from "../../markdown"
import { runDependencyAudit } from "../../deps/scan"
import type { DepsAuditReport } from "../../deps/report"
import { runApiAudit, type ApiAuditResult } from "../../contract/api"
import { runDatabaseAudit, type DatabaseAuditResult } from "../../rules/database"
import { runArtifactProfiles } from "../../rules/architecture/scan"
import { runMcpAudit, type RunMcpAuditResult } from "../../../mcp/audit"
import type { MarketMcpReport } from "../../market-report"
import type { AuditWorkflowResult } from "../../workflow"
import { attemptSection, type SectionAttempt } from "../collect/helpers"
import { buildMarketMcpReport } from "../collect/market"
import type { AuditReportOptions } from "../types/options"

type ProfileAttempt = SectionAttempt<Awaited<ReturnType<typeof runArtifactProfiles>>>

/** Domain audits a full project report adds to the workflow scan. */
export type Adapters = {
  api?: ApiAuditResult
  database?: DatabaseAuditResult
  mcp?: MarketMcpReport
  deps?: DepsAuditReport
  profile?: ProfileAttempt
  extraFindings: AuditFinding[]
  failures: {
    api?: string
    database?: string
    deps?: string
  }
}

/** The attempts the market layer runs; every one is optional by design. */
type Attempts = {
  profile: ProfileAttempt | undefined
  api: SectionAttempt<ApiAuditResult> | undefined
  database: SectionAttempt<DatabaseAuditResult> | undefined
  deps: SectionAttempt<DepsAuditReport> | undefined
  mcp: SectionAttempt<RunMcpAuditResult> | undefined
}

async function runAttempts(options: AuditReportOptions, root: string, marketLayer: boolean): Promise<Attempts> {
  if (!marketLayer) return { profile: undefined, api: undefined, database: undefined, deps: undefined, mcp: undefined }
  return {
    profile: await attemptSection(() => runArtifactProfiles(root)),
    api: await attemptSection(() => runApiAudit(root)),
    database: await attemptSection(() => runDatabaseAudit(root)),
    deps: options.deps ? undefined : await attemptSection(() => runDependencyAudit({ root, baselinePath: null })),
    mcp: await attemptSection(() => runMcpAudit({ root, includeProject: true })),
  }
}

/** Findings no workflow detector reported, ordered so the ledger is stable. */
function extraFindings(workflow: AuditWorkflowResult, sources: AuditFinding[]): AuditFinding[] {
  const workflowIds = new Set(workflow.findings.map((finding) => finding.id))
  return dedupeFindings(sources)
    .filter((finding) => !workflowIds.has(finding.id))
    .sort(
      (left, right) =>
        compareCodepoints(left.ruleId, right.ruleId) ||
        compareCodepoints(left.path, right.path) ||
        left.line - right.line,
    )
}

/** The resolved sections: a failed attempt contributes a failure, not a value. */
function resolved(attempts: Attempts, options: AuditReportOptions) {
  return {
    deps: options.deps ?? (attempts.deps?.ok ? attempts.deps.value : undefined),
    api: attempts.api?.ok ? attempts.api.value : undefined,
    database: attempts.database?.ok ? attempts.database.value : undefined,
  }
}

/** Only failed attempts with something to report, keyed by domain. */
function failuresOf(attempts: Attempts) {
  return {
    ...(attempts.api && !attempts.api.ok ? { api: attempts.api.error } : {}),
    ...(attempts.database && !attempts.database.ok ? { database: attempts.database.error } : {}),
    ...(attempts.deps && !attempts.deps.ok ? { deps: attempts.deps.error } : {}),
  }
}

/** Run the adapter audits; one failure is reported in the ledger, never fatal. */
export async function collectAdapters(
  options: AuditReportOptions,
  root: string,
  marketLayer: boolean,
  workflow: AuditWorkflowResult,
): Promise<Adapters> {
  const attempts = await runAttempts(options, root, marketLayer)
  const { deps, api, database } = resolved(attempts, options)
  const mcp = marketLayer ? buildMarketMcpReport(root, attempts.mcp, attempts.profile) : undefined
  const domainSources = [
    ...(attempts.profile?.ok ? attempts.profile.value.findings : []),
    ...(api ? api.findings : []),
    ...(database ? database.findings : []),
    ...(deps ? deps.findings : []),
  ]
  return {
    ...(api ? { api } : {}),
    ...(database ? { database } : {}),
    ...(mcp ? { mcp } : {}),
    ...(deps ? { deps } : {}),
    ...(attempts.profile ? { profile: attempts.profile } : {}),
    extraFindings: marketLayer ? extraFindings(workflow, domainSources) : [],
    failures: failuresOf(attempts),
  }
}
