// The sections of one audit rendering.

import { renderReviewQuality } from "@/nocowboy/roadmap/review-quality"
import { tail } from "./paths"
import type { AuditRun } from "./types"

/** The verdict banner, which names the mode being audited. */
function banner(result: AuditRun): string {
  const verdict = result.ok ? "PASS" : "FAIL"
  const timeout = result.timedOut ? " (timeout)" : ""
  if (result.mode === "completion") return `Completion audit (scoped promotion) — ${verdict}${timeout}`
  if (result.mode === "scoped") {
    return `Scoped completion audit (dependency boundary) — ${result.ok ? "PASS (early signal only)" : "FAIL"}${timeout}`
  }
  return `Completion audit (whole roadmap) — ${verdict}${timeout}`
}

/** Scope and directive counters. */
function scopeLines(result: AuditRun): string[] {
  const scope = result.scope
    ? [`mode: ${result.mode ?? "full"}`, `scope: ${result.scope.features.length} feature(s) — ${result.scope.reason}`]
    : []
  const metrics = result.metrics
    ? [
        `directives: ${result.metrics.directives} (scope ${result.metrics.scopeSize}), runs: ${result.metrics.runs} (full ${result.metrics.fullRuns}, scoped ${result.metrics.scopedRuns}, completion ${result.metrics.completionRuns})`,
      ]
    : []
  return [...scope, ...metrics]
}

/** The artifacts the run produced: code audit and completion report. */
function artifactLines(result: AuditRun): string[] {
  const codeAudit = result.codeAudit
    ? [
        `code audit: ${result.codeAudit.command} (${result.codeAudit.ok ? "PASS" : `FAIL exit ${result.codeAudit.exitCode}`})`,
      ]
    : []
  const fullReport = result.fullReport
    ? [
        result.fullReport.ok
          ? `completion audit report: ${result.fullReport.path}`
          : `completion audit report: FAIL — ${result.fullReport.error ?? "unknown error"}`,
      ]
    : []
  return [...codeAudit, ...fullReport]
}

/** The banner: mode, command, scope and cost. */
export function headerLines(result: AuditRun): string[] {
  return [
    banner(result),
    ...(result.command ? [`command: ${result.command}`] : []),
    ...scopeLines(result),
    ...artifactLines(result),
  ]
}

/** Root, head, exit, duration and the wave counters. */
export function countLines(result: AuditRun, input: { root?: string; build?: string }): string[] {
  const wave = result.wave
    ? [
        `wave: ${result.wave.processed} processed, ${result.wave.remaining} remaining${result.partial ? " (partial — the next run resumes)" : ""}`,
      ]
    : []
  return [
    ...(input.root ? [`root: ${input.root}`] : []),
    ...(result.head ? [`head: ${result.head.slice(0, 12)}`] : []),
    ...(result.exitCode !== undefined ? [`exit: ${result.exitCode}`] : []),
    ...(result.durationMs ? [`duration: ${(result.durationMs / 1000).toFixed(1)}s`] : []),
    ...(result.interrupted
      ? [`interrupted: ${result.interruptedReason ?? "the verifier did not reach a verdict"}`]
      : []),
    ...wave,
    `roadmap: ${result.done}/${result.total} done`,
    ...(input.build ? [`build: ${input.build}`] : []),
  ]
}

/** What the run moved, held, skipped, and warned about. */
export function outcomeLines(result: AuditRun): string[] {
  const held =
    result.held && result.held.length > 0
      ? [
          `held merged (no batch-review evidence; run \`nocowboy roadmap waive-batch --apply\`): ${result.held.join(", ")}`,
        ]
      : []
  const reopened =
    result.reopened && result.reopened.length > 0
      ? [`re-opened a failing done feature for a fix: ${result.reopened.join(", ")}`]
      : []
  const skipped =
    result.skipped && result.skipped.length > 0
      ? [
          "skipped directives (NOT proven by this audit):",
          ...result.skipped.map((item) => `  - ${item.id}: ${item.directive} (${item.reason})`),
        ]
      : []
  return [
    ...(result.promoted.length > 0 ? [`promoted to done: ${result.promoted.join(", ")}`] : []),
    ...(result.returned.length > 0 ? [`failed the audit (rework, stays merged): ${result.returned.join(", ")}`] : []),
    ...held,
    ...reopened,
    ...skipped,
    ...(result.reviewQuality ? [renderReviewQuality(result.reviewQuality)] : []),
    ...(result.qualityTicket?.opened ? [`review-quality ticket: ${result.qualityTicket.path}`] : []),
    ...(result.warnings.length > 0 ? ["warnings:", ...result.warnings.map((item) => `  ${item}`)] : []),
    ...(result.output ? ["", "--- last output ---", tail(result.output, result.ok ? 20 : 80)] : []),
  ]
}

/** The closing advice, which depends on the mode and the verdict. */
export function footerLines(result: AuditRun, input: { forced?: string[]; forcedSkipped?: string[] }): string[] {
  const lines: string[] = []
  if (result.mode === "scoped") {
    lines.push(
      "",
      result.ok
        ? "This scoped PASS is an early signal: nothing was promoted to done. The completion audit at the end of the run promotes merged work."
        : "The scoped boundary audit FAILED. Affected features were returned/re-opened for a fix; do not start new work.",
    )
  }
  if (result.mode === "completion") {
    lines.push(
      "",
      result.ok
        ? "This completion audit verified the merged work in flight and its one-hop dependents; it promoted them without sweeping the finished archive."
        : "The completion audit FAILED. Affected merged features stay merged for rework; do not start new work until it passes.",
    )
  }
  if (!result.ok && result.mode !== "scoped" && result.mode !== "completion") {
    lines.push(
      "",
      "The audit FAILED. Failing items were returned/re-opened for a fix; the harness will work them.",
      "Do not mark anything done yourself, do not start the next item, and do not merge another branch.",
      "Fix the trunk (or the regressed feature), then run the audit again.",
    )
  }
  if (input.forced && input.forced.length > 0) {
    lines.push(
      "",
      `FORCED: ${input.forced.join(", ")} was still in_progress, so its own verify directives were not part of this audit.`,
    )
  }
  if (input.forcedSkipped && input.forcedSkipped.length > 0) {
    lines.push("", "Skipped directives (explicitly NOT verified):", ...input.forcedSkipped)
  }
  return lines
}
