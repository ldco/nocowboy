// Completion audit as a wave: verify one feature, settle it, then move on.

import { Autopilot } from "@/nocowboy/session/autopilot"
import type { AuditMode, AuditScope } from "@/nocowboy/roadmap/audit-scope"
import { abortReason } from "./verifier-run"
import { releaseGate } from "./release-half"
import type { VerifierRun } from "./verifier-half"
import { finalizeWave } from "./completion-final"
import type { AuditInput, AuditRun } from "./types"
import { waveFlusher, waveSetup } from "./wave-setup"
import { waveStep } from "./wave-step"

/** True when the next feature no longer fits in the remaining budget. */
function budgetSpent(args: { deadline: number; timeoutMs: number; processed: number; measuredMs: number }): boolean {
  // Starting a feature that cannot finish is the worst outcome: it burns its
  // whole cost and yields no verdict. The 20 % margin alone only says "there
  // is still time", not "there is enough time for the next feature", so the
  // measured average is subtracted as well.
  const margin = Math.floor(args.timeoutMs * 0.2)
  const remainingMs = args.deadline - Date.now()
  if (remainingMs < margin) return true
  if (args.processed === 0) return false
  const projectedMs = Math.ceil(args.measuredMs / args.processed)
  return remainingMs - margin < projectedMs
}

/**
 * The plan's project gate, run once before any item (ADR-031 D1).
 *
 * Returns true when the wave must stop: a scope-wide failure blames no item, so
 * nothing is settled or promoted, and the failure text is the run's output.
 */
async function openProjectGate(args: {
  input: AuditInput
  timeoutMs: number
  ordered: string[]
  byId: Map<string, any>
  state: { failures: { id: string; text: string }[]; interrupted: boolean; interruptedReason?: string; gateFailure?: string }
  cache: Map<string, VerifierRun>
  warnings: string[]
}): Promise<boolean> {
  const gate = await releaseGate({
    root: args.input.root,
    features: args.ordered.map((id) => args.byId.get(id)).filter((row) => row !== undefined),
    timeoutMs: args.timeoutMs,
    ...(args.input.signal ? { signal: args.input.signal } : {}),
    ...(args.input.onProgress
      ? { onOutput: args.input.onProgress, onProgress: args.input.onProgress }
      : {}),
    cache: args.cache,
  })
  if (gate.commands > 0 && !gate.failure && !gate.cancelled) {
    args.warnings.push(`release gate: ${gate.commands} project-wide proof(s) passed once for the whole plan`)
  }
  if (!gate.failure && !gate.cancelled) return false
  if (gate.failure) args.state.failures.push({ id: "release-gate", text: gate.failure })
  if (gate.cancelled) {
    args.state.interrupted = true
    args.state.interruptedReason = gate.failure ?? "the release gate was interrupted"
  } else {
    args.state.gateFailure = gate.failure
  }
  return true
}

/**
 * Completion audit as a wave: verify one feature, settle it (promote/return) to
 * disk immediately, then move on.
 *
 * Why not one batch: the old path verified the whole scope, then settled once.
 * A verifier killed after 4 of 5 features discarded all four results, so a
 * 43-feature completion audit that never reached its last directive promoted
 * nothing, run after run. The wave makes progress durable: a promotion settles
 * and (at a checkpoint) archives before the next feature starts.
 *
 * The wave stops only BETWEEN features — on an interruption (cancel/timeout/
 * signal), when the remaining time budget is below 20 %, or when
 * NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES is reached. It never blames an
 * unprocessed feature and never writes `ok: false` to one: an interruption is
 * not evidence against code nobody disproved.
 */
export async function runCompletionWave(args: {
  input: AuditInput
  rows: any[]
  scope: AuditScope
  timeoutMs: number
  warnings: string[]
  summary: Autopilot.RoadmapSummary
}): Promise<AuditRun> {
  const { input, scope } = args
  const mode: AuditMode = "completion"
  const warnings = [...args.warnings]
  const started = Date.now()
  const { byId, ordered, state, ctx, waveLimit, checkpointEvery, deadline } = waveSetup({
    input,
    rows: args.rows,
    scope,
    timeoutMs: args.timeoutMs,
    warnings,
  })
  // Measured cost of the features already verified in this wave. A fixed batch
  // size had to be guessed by hand (and was guessed wrong); the average is the
  // only honest estimate of whether the NEXT feature still fits.
  let measuredMs = 0
  const flush = waveFlusher(input.root, warnings)

  // The project gate runs before any item: it is declared once by the plan, not
  // once per item, and a failing gate may promote nothing.
  const stop = await openProjectGate({
    input,
    timeoutMs: args.timeoutMs,
    ordered,
    byId,
    state,
    cache: ctx.cache,
    warnings,
  })
  if (stop) {
    return finalizeWave({ input, summary: args.summary, scope, mode, state, ordered, started, checkpointEvery, flush })
  }

  for (const id of ordered) {
    if (input.signal?.aborted) {
      state.interrupted = true
      state.interruptedReason = abortReason(input.signal)
      break
    }
    if (waveLimit !== undefined && state.processed >= waveLimit) break
    if (budgetSpent({ deadline, timeoutMs: args.timeoutMs, processed: state.processed, measuredMs })) {
      state.stoppedForBudget = true
      break
    }
    const feature = byId.get(id)
    if (!feature) continue
    const featureStarted = Date.now()
    await waveStep(ctx, id, feature)
    measuredMs += Date.now() - featureStarted
    if (state.interrupted) break
    if (state.processed % checkpointEvery === 0) {
      flush(
        `docs(roadmap): completion audit wave — ${state.promoted.length} promoted, ${state.returned.length} returned`,
      )
    }
  }

  return finalizeWave({
    input,
    summary: args.summary,
    scope,
    mode,
    state,
    ordered,
    started,
    checkpointEvery,
    flush,
  })
}
