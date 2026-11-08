/**
 * Devops adapter conformance.
 *
 * An adapter is not trusted because it declares checks: conformance executes
 * the adapter against a defect corpus and a clean corpus. The defect corpus must
 * produce at least one finding with `file:line` evidence and a documented
 * config check; the clean corpus must produce nothing. Registration refuses an
 * adapter whose corpora are empty or whose clean corpus fires, so an adapter
 * with a false positive cannot enter the shipped registry.
 */

import type { AuditFinding } from "../finding"
import type { InfraAdapter } from "./types"

type InfraConformanceCheck = "corpus" | "defect" | "clean" | "evidence"

export interface InfraConformanceIssue {
  adapter: string
  check: InfraConformanceCheck
  detail: string
}

export class InfraConformanceError extends Error {
  readonly adapter: string
  readonly issues: readonly InfraConformanceIssue[]

  constructor(adapter: string, issues: readonly InfraConformanceIssue[]) {
    super(
      `devops adapter ${adapter} failed conformance with ${issues.length} issue(s): ${issues
        .map((issue) => `[${issue.check}] ${issue.detail}`)
        .join("; ")}`,
    )
    this.name = "InfraConformanceError"
    this.adapter = adapter
    this.issues = issues
  }
}

function evidenceIsAnchored(finding: AuditFinding): boolean {
  return (
    finding.evidence.some((item) => new RegExp(`^${escapeRegExp(finding.path)}:${finding.line} — `).test(item)) &&
    finding.evidence.some((item) => item.startsWith(`config check: ${finding.ruleId} `))
  )
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Run an adapter's own defect and clean corpora. */
export function runInfraConformance(adapter: InfraAdapter): InfraConformanceIssue[] {
  const issues: InfraConformanceIssue[] = []
  const push = (check: InfraConformanceCheck, detail: string): void => {
    issues.push({ adapter: adapter.id, check, detail })
  }

  if (!adapter.id.trim()) push("corpus", "adapter id is empty")
  if (!adapter.title.trim()) push("corpus", "adapter title is empty")
  if (adapter.tools.length === 0) push("corpus", "adapter covers no tool")
  if (adapter.conformance.defect.length === 0) push("corpus", "adapter has no defect corpus")
  if (adapter.conformance.clean.length === 0) push("corpus", "adapter has no clean corpus")
  if (issues.length > 0) return issues

  if (!adapter.conformance.defect.some((file) => adapter.matches(file))) {
    push("corpus", "no defect-corpus file is matched by the adapter")
  }
  if (!adapter.conformance.clean.some((file) => adapter.matches(file))) {
    push("corpus", "no clean-corpus file is matched by the adapter")
  }

  const defectFindings = adapter.analyze(adapter.conformance.defect)
  if (defectFindings.length === 0) {
    push("defect", "the defect corpus produced no finding")
  }
  for (const finding of defectFindings) {
    if (finding.path.trim() === "" || finding.line < 1) push("evidence", "a finding has no path/line anchor")
    if (!evidenceIsAnchored(finding)) push("evidence", `finding ${finding.ruleId} lacks file:line or config-check evidence`)
  }

  const cleanFindings = adapter.analyze(adapter.conformance.clean)
  for (const finding of cleanFindings) {
    push("clean", `the clean corpus produced ${finding.ruleId} at ${finding.path}:${finding.line}`)
  }
  return issues
}
