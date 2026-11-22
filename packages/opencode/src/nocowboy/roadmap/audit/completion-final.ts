// Closing a completion wave: the residue, the report and the final summary.

import { Autopilot } from "@/nocowboy/session/autopilot"
import { attachRemediation } from "@/nocowboy/roadmap/archive"
import type { AuditMode, AuditScope } from "@/nocowboy/roadmap/audit-scope"
import { planRemediation } from "@/nocowboy/roadmap/remediation"
import { escalateRemediationPending } from "./escalation"
import { readRoadmapFile } from "./paths"
import { recordAuditMetrics } from "./metrics"
import { syncLinkedTasks } from "./task-sync"
import type { AuditInput, AuditRun, AuditSkippedDirective, InReviewFailure } from "./types"

/** Everything the loop accumulated; only the close-out reads it. */
export interface WaveState {
  warnings: string[]
  interrupted: boolean
  interruptedReason: string | undefined
  stoppedForBudget: boolean
  /** The scope-wide project gate failed: no item is blamed and nothing promotes. */
  gateFailure?: string
  settleOk: boolean
  promoted: string[]
  returned: string[]
  held: string[]
  reopened: string[]
  failures: InReviewFailure[]
  skipped: AuditSkippedDirective[]
  directivesRun: number
  processed: number
  auditHead: string
  plans: Map<string, ReturnType<typeof planRemediation>>
}

/** Say why the wave stopped short of its scope, if it did. */
function residualWarnings(args: {
  warnings: string[]
  interrupted: boolean
  interruptedReason: string | undefined
  remaining: number
  processed: number
  total: number
  stoppedForBudget: boolean
  gateFailure?: string
}): void {
  const { warnings, interrupted, interruptedReason, remaining, processed, total } = args
  if (args.gateFailure) {
    warnings.push(`the project gate failed, so this run promoted nothing: ${args.gateFailure}`)
    return
  }
  if (interrupted) {
    warnings.push(
      `the roadmap audit was interrupted before it finished (${interruptedReason ?? "the verifier did not reach a verdict"}); ` +
        `its verdict is incomplete, so unverified item(s) were not returned — ${remaining} item(s) stay merged for the next run`,
    )
    return
  }
  if (remaining === 0) return
  warnings.push(
    `the completion audit wave processed ${processed} of ${total} feature(s); ` +
      `${remaining} item(s) stay merged and are picked up by the next run (${args.stoppedForBudget ? "time budget" : "wave limit"})`,
  )
}

/** Attach the repair plan to every returned/re-opened item, then escalate. */
async function attachWaveRemediation(root: string, sessionID: string | undefined, state: WaveState): Promise<void> {
  const { warnings, returned, reopened, plans } = state
  const needsRemediation = [...returned, ...reopened].filter((id) => plans.has(id))
  if (needsRemediation.length === 0) return
  const attached = attachRemediation(root, needsRemediation, plans)
  if (!attached.ok) {
    warnings.push(`could not attach the repair plan: ${attached.error ?? "unknown error"}`)
  } else if (attached.updated.length > 0) {
    warnings.push(`repair plan attached to: ${attached.updated.join(", ")}`)
  }
  warnings.push(...attached.warnings)
  await escalateRemediationPending(root, sessionID)
}

/** The run a closed wave returns: verdict, residue and the report body. */
function buildWaveRun(args: {
  mode: AuditMode
  scope: AuditScope
  state: WaveState
  ordered: number
  remaining: number
  durationMs: number
  summary: Autopilot.RoadmapSummary
  finalSummary: Autopilot.RoadmapSummary
  metrics: ReturnType<typeof recordAuditMetrics>
  ok: boolean
}): AuditRun {
  const { state, remaining, ordered } = args
  const { promoted, returned, reopened, warnings } = state
  return {
    ok: args.ok,
    command: `${args.mode} verify wave (${ordered} feature(s))`,
    head: state.auditHead,
    mode: args.mode,
    scope: args.scope,
    metrics: args.metrics,
    skipped: state.skipped,
    done: args.finalSummary.done,
    total: args.finalSummary.total,
    inProgress: args.finalSummary.inProgress,
    exitCode: args.ok ? 0 : 1,
    timedOut: state.interrupted && state.interruptedReason?.startsWith("timeout") === true,
    ...(state.interrupted
      ? { interrupted: true, ...(state.interruptedReason ? { interruptedReason: state.interruptedReason } : {}) }
      : {}),
    ...(remaining > 0 || state.interrupted ? { partial: true } : {}),
    wave: { processed: state.processed, remaining, promoted, returned },
    output: state.failures.map((failure) => failure.text).join("\n"),
    durationMs: args.durationMs,
    promoted,
    returned,
    ...(state.held.length > 0 ? { held: state.held } : {}),
    ...(reopened.length > 0 ? { reopened } : {}),
    warnings,
  }
}

/** Settle the board, attach repair plans and build the run the caller returns. */
export async function finalizeWave(args: {
  input: AuditInput
  summary: Autopilot.RoadmapSummary
  scope: AuditScope
  mode: AuditMode
  state: WaveState
  ordered: string[]
  started: number
  checkpointEvery: number
  flush: (message: string) => void
}): Promise<AuditRun> {
  const { input, state } = args
  const { warnings, promoted, returned, reopened } = state
  await syncLinkedTasks({ root: input.root, closed: promoted, reopened, warnings })

  const remaining = Math.max(0, args.ordered.length - state.processed)
  if (state.processed > 0 && state.processed % args.checkpointEvery !== 0) {
    args.flush(`docs(roadmap): completion audit wave — ${promoted.length} promoted, ${returned.length} returned`)
  }
  residualWarnings({
    warnings,
    interrupted: state.interrupted,
    interruptedReason: state.interruptedReason,
    remaining,
    processed: state.processed,
    total: args.ordered.length,
    stoppedForBudget: state.stoppedForBudget,
    ...(state.gateFailure ? { gateFailure: state.gateFailure } : {}),
  })
  await attachWaveRemediation(input.root, input.sessionID, state)

  const after = readRoadmapFile(input.root)
  const finalSummary = after.error ? args.summary : Autopilot.roadmapSummaryFrom(after.json)
  const durationMs = Date.now() - args.started
  const ok = !state.interrupted && state.failures.length === 0 && state.settleOk
  const metrics = recordAuditMetrics(input.root, {
    mode: args.mode,
    scopeSize: args.ordered.length,
    directives: state.directivesRun,
    durationMs,
  })
  return buildWaveRun({
    mode: args.mode,
    scope: args.scope,
    state,
    ordered: args.ordered.length,
    remaining,
    durationMs,
    summary: args.summary,
    finalSummary,
    metrics,
    ok,
  })
}
