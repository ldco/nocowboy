import type { AuditLast } from "@/nocowboy/roadmap/audit-attempts"
import { batch } from "./pool"

/**
 * Completion audit: the second of the two-stage post-merge audit. Merge gate (merge integrity) is
 * inside worktree finish and always runs; this one is the expensive
 * whole-roadmap functional check in the merged trunk. The harness blocks
 * starting new work until it passes (in-flight items may still finish), so the
 * text is not a suggestion.
 */
export function auditInstruction(input: {
  pending: boolean
  merged?: number
  last?: AuditLast
  inProgress?: string[]
  /** The harness already failed this audit at the same HEAD/done state. */
  manual?: boolean
}): string {
  if (!input.pending) return ""
  if (input.inProgress && input.inProgress.length > 0) {
    return [
      `POST-MERGE AUDIT PENDING: a merged stage is awaiting the audit, but these items are still in_progress: ${input.inProgress.join(", ")}.`,
      "Approve any in-flight work once its reviewer passes; worktree review records in_review, and the harness finish moves only approved merged work to merged — never done, and never an unmerged item.",
      "Then run completion_audit(action=\"run\"). Its verify directives are skipped while an item is in_progress, so an audit now would be a false pass.",
    ].join("\n")
  }
  if (input.manual) {
    if (input.last?.interrupted && (input.last.interruptedStreak ?? 1) >= 3) {
      // Three interrupted attempts at the same (head, done, mode) made no
      // progress. Telling the model to run the same audit again is what spun
      // PM4 for 2 h 03 min; name the cause and the cure instead.
      return [
        "COMPLETION AUDIT IS STUCK — escalation P1:",
        `The audit was interrupted ${input.last.interruptedStreak ?? 1} times at the same HEAD and done-count without reaching a verdict.`,
        `reason: ${input.last.interruptedReason ?? "the verifier never reached a verdict"}`,
        "Re-running it unchanged will fail the same way, so the harness stopped the automatic retry.",
        "Fix the cause first: raise NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS, or split the heavy verify directive into smaller commands. Do not promote anything yourself; the harness audits again once the trunk state or the limits change.",
      ].join("\n")
    }
    if (input.last?.ok) {
      return [
        "AUDIT ALREADY RAN AT THIS HEAD:",
        "The last verdict was a SCOPED PASS (an early boundary signal). It verified the merged-since-last scope but did not promote anything; merged work still needs the full completion audit.",
        "If nothing is ready, wait for the run to drain so the completion audit can promote the merged work; do not re-run the scoped audit unchanged.",
      ].join("\n")
    }
    return [
      "POST-MERGE AUDIT REQUIRED (completion-audit):",
      "The last audit FAILED at this exact HEAD and done-count; the harness will not re-run it unchanged.",
      "Fix the trunk, then run completion_audit(action=\"run\") manually. Do not start new worktrees; in-flight items may finish and merge.",
    ].join("\n")
  }
  return [
    "POST-MERGE AUDIT REQUIRED (completion-audit):",
    ...(input.merged ? [`${input.merged} merge(s) have landed since the last passing roadmap audit.`] : []),
    'Run completion_audit(action="run") in the trunk now. It must PASS before you start a new worktree; in-flight items may finish and merge.',
    "If it fails, fix the trunk and run it again. Never mark a failed audit as passed, and never promote an item to done yourself.",
    ...(input.last && !input.last.ok ? ["The last recorded audit FAILED."] : []),
  ].join("\n")
}

/** The harness ran completion-audit itself and it passed. */
export function auditPassedText(input: { done: number; total: number; durationMs: number }): string {
  return [
    `COMPLETION AUDIT PASSED — ${input.done}/${input.total} done features verified in the trunk (${(input.durationMs / 1000).toFixed(1)}s).`,
    "The post-merge gate is clear; you may start the next roadmap item.",
  ].join("\n")
}

/** The harness ran completion-audit itself and it failed. */
export function auditFailedText(input: { done: number; total: number; output?: string; timedOut?: boolean }): string {
  const tail = (input.output ?? "").trimEnd().split("\n").slice(-40).join("\n")
  return [
    `COMPLETION AUDIT FAILED — the whole-roadmap verifier failed in the trunk (${input.done}/${input.total} done)${input.timedOut ? " (timeout)" : ""}.`,
    "Do NOT start new work. Fix the trunk, then run completion_audit(action=\"run\") again.",
    ...(tail ? ["", "--- last audit output ---", tail] : []),
  ].join("\n")
}

/**
 * A scoped (dependency-boundary) audit passed. It is an early signal, not a
 * completion verdict: the text must never read as a full PASS, or merged work
 * would look settled while the promotion gate is still closed.
 */
export function auditScopedPassedText(input: {
  scope: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
  durationMs: number
  directives: number
}): string {
  return [
    `SCOPED AUDIT PASSED — early signal only (${input.scope.features.length} feature(s), ${input.directives} directive(s), ${(input.durationMs / 1000).toFixed(1)}s).`,
    `scope: ${input.scope.reason}`,
    "This is NOT a completion audit: nothing was promoted to done and merged work is still pending the full sweep at the end of the run.",
    "The dependency boundary is clear; continue with the next ready item.",
  ].join("\n")
}

/**
 * A completion audit passed: it verified the merged work in flight plus its
 * one-hop dependents and promoted them. It is a real verdict (unlike the
 * scoped early signal), but it is not the whole-archive sweep — say both.
 */
export function auditCompletionPassedText(input: {
  scope: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
  promoted: string[]
  returned: string[]
  /** Merged rows that could not be promoted (no runnable proof). */
  notPromoted?: string[]
  done: number
  total: number
  durationMs: number
  directives: number
}): string {
  const skipped = input.notPromoted ?? []
  return [
    `COMPLETION AUDIT PASSED — completion audit of the merged work in flight (${input.directives} directive(s), ${(input.durationMs / 1000).toFixed(1)}s).`,
    `scope: ${input.scope.reason}`,
    ...(input.promoted.length > 0
      ? [`promoted to done: ${input.promoted.join(", ")} (roadmap: ${input.done}/${input.total} done).`]
      : [
          skipped.length > 0
            ? `Nothing was promoted: ${skipped.join(", ")} have no verifiable proof (a merged row needs a runnable verify directive and a merge-audit artifact).`
            : "Nothing was promoted: no merged row was verifiable in this scope.",
        ]),
    ...(input.promoted.length > 0 && skipped.length > 0
      ? [`not promoted (no verifiable proof): ${skipped.join(", ")}`]
      : []),
    ...(input.returned.length > 0 ? [`failed the audit (rework, stays merged): ${input.returned.join(", ")}`] : []),
    "The post-merge gate is clear; you may start the next roadmap item. The finished archive was not re-swept.",
  ].join("\n")
}

/** A completion audit failed: the merged work in flight was routed back. */
export function auditCompletionFailedText(input: {
  scope: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
  returned: string[]
  reopened: string[]
  output?: string
  timedOut?: boolean
}): string {
  const tail = (input.output ?? "").trimEnd().split("\n").slice(-40).join("\n")
  return [
    `COMPLETION AUDIT FAILED — the completion audit found a regression in the merged work in flight${input.timedOut ? " (timeout)" : ""}.`,
    `scope: ${input.scope.reason}`,
    ...(input.returned.length > 0 ? [`failed the audit (rework, stays merged): ${input.returned.join(", ")}`] : []),
    ...(input.reopened.length > 0 ? [`re-opened done feature(s) for a fix: ${input.reopened.join(", ")}`] : []),
    "Do NOT start new work and do not start a new batch. Fix the trunk, then let the harness re-run the audit.",
    ...(tail ? ["", "--- last audit output ---", tail] : []),
  ].join("\n")
}

/** A scoped boundary audit failed: affected features were routed back. */
export function auditScopedFailedText(input: {
  scope: { features: string[]; mergedSinceLast: string[]; dependents: string[]; reason: string }
  returned: string[]
  reopened: string[]
  output?: string
  timedOut?: boolean
}): string {
  const tail = (input.output ?? "").trimEnd().split("\n").slice(-40).join("\n")
  return [
    `SCOPED AUDIT FAILED — the boundary check found a regression${input.timedOut ? " (timeout)" : ""}.`,
    `scope: ${input.scope.reason}`,
    ...(input.returned.length > 0 ? [`failed the audit (rework, stays merged): ${input.returned.join(", ")}`] : []),
    ...(input.reopened.length > 0 ? [`re-opened done feature(s) for a fix: ${input.reopened.join(", ")}`] : []),
    "Do NOT start new work. Fix the trunk, then let the harness re-run the audit.",
    ...(tail ? ["", "--- last scoped audit output ---", tail] : []),
  ].join("\n")
}
