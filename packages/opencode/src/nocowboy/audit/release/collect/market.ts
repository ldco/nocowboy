// The MCP declaration audit folded into a market row.

import { profileRows, type MarketMcpReport } from "../../market-report"
import { runArtifactProfiles } from "../../rules/architecture/scan"
import { runMcpAudit } from "../../../mcp/audit"
import type { RunMcpAuditResult } from "../../../mcp/audit"
import { repoRelative, type SectionAttempt } from "./helpers"

export function buildMarketMcpReport(
  root: string,
  attempt: SectionAttempt<RunMcpAuditResult> | undefined,
  profiles: SectionAttempt<ReturnType<typeof runArtifactProfiles>> | undefined,
): MarketMcpReport {
  const profile = profiles?.ok ? profiles.value.profiles.find((entry) => entry.id === "mcp") : undefined
  const tools = profile ? (profileRows([profile])[0] ?? null) : null
  if (!attempt) {
    return {
      configs: [],
      skipped: [],
      servers: [],
      findings: [],
      tools,
      failure: "the MCP declaration audit did not run",
    }
  }
  if (!attempt.ok)
    return {
      configs: [],
      skipped: [],
      servers: [],
      findings: [],
      tools,
      failure: attempt.error,
    }
  return {
    configs: attempt.value.files.map((file) => repoRelative(root, file)).sort(),
    skipped: [],
    servers: attempt.value.report.servers.map((server) => ({
      name: server.name,
      source: repoRelative(root, server.source),
      enabled: server.enabled,
      transport: server.transport,
      status: server.status,
      reason: server.reason,
    })),
    findings: attempt.value.report.findings.map((finding) => ({
      source: repoRelative(root, finding.source),
      server: finding.server,
      kind: finding.kind,
      severity: finding.severity,
      reason: finding.reason,
    })),
    tools,
  }
}
