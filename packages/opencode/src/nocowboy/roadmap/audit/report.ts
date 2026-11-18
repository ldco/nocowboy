// One canonical rendering for an audit result.

import { countLines, footerLines, headerLines, outcomeLines } from "./report-parts"
import type { AuditRun } from "./types"

/**
 * One canonical rendering for an audit result. The `completion_audit` tool and the
 * deterministic `/completion-audit` command must not describe the same run
 * differently, so both call this.
 */
export function formatResult(
  result: AuditRun,
  input: { root?: string; build?: string; forced?: string[]; forcedSkipped?: string[] } = {},
): string {
  return [
    ...headerLines(result),
    ...countLines(result, input),
    ...outcomeLines(result),
    ...footerLines(result, input),
  ].join("\n")
}
