// Building a completion wave: order, scope gates, state and limits.

import { archiveTerminalFeatures } from "@/nocowboy/roadmap/archive"
import { idOf as scopeId, statusOf, type AuditScope } from "@/nocowboy/roadmap/audit-scope"
import { completionGates } from "./completion-gates"
import type { WaveState } from "./completion-final"
import { head } from "./paths"
import { auditCheckpointFeatures, auditWaveFeatureLimit, commitReviewMetadata, orderByDependencies } from "./promote"
import type { AuditInput } from "./types"
import type { runVerifier } from "./verifier-run"
import type { WaveContext } from "./wave-step"

interface WaveSetup {
  byId: Map<string, any>
  ordered: string[]
  state: WaveState
  ctx: WaveContext
  waveLimit: number | undefined
  checkpointEvery: number
  deadline: number
}

/** Order the scope, read the scope-wide gates and open the wave state. */
export function waveSetup(args: {
  input: AuditInput
  rows: any[]
  scope: AuditScope
  timeoutMs: number
  warnings: string[]
}): WaveSetup {
  const { input, scope, warnings } = args
  const byId = new Map<string, any>()
  for (const row of args.rows) {
    const id = scopeId(row)
    if (id) byId.set(id, row)
  }
  const ordered = orderByDependencies(scope.features, byId)
  const mergedInScope = ordered.filter((id) => statusOf(byId.get(id)) === "merged")
  const doneInScope = new Set(ordered.filter((id) => statusOf(byId.get(id)) === "done"))
  const auditHead = head(input.root)
  const gates = completionGates({ root: input.root, rows: args.rows, mergedInScope, byId, warnings })
  const state: WaveState = {
    warnings,
    interrupted: false,
    interruptedReason: undefined,
    stoppedForBudget: false,
    settleOk: true,
    promoted: [],
    returned: [],
    held: [],
    reopened: [],
    failures: [],
    skipped: [],
    directivesRun: 0,
    processed: 0,
    auditHead,
    plans: gates.plans,
  }
  const ctx: WaveContext = {
    input,
    timeoutMs: args.timeoutMs,
    auditHead,
    doneInScope,
    rejected: gates.rejected,
    holds: gates.batchReviewEvidence.unproven,
    plans: gates.plans,
    addPlan: gates.addPlan,
    cache: new Map<string, Awaited<ReturnType<typeof runVerifier>>>(),
    state,
  }
  return {
    byId,
    ordered,
    state,
    ctx,
    waveLimit: auditWaveFeatureLimit(),
    checkpointEvery: auditCheckpointFeatures(),
    deadline: Date.now() + args.timeoutMs,
  }
}

/** Archive and commit the wave's durable progress so far. */
export function waveFlusher(root: string, warnings: string[]): (message: string) => void {
  return (message: string) => {
    const archived = archiveTerminalFeatures(root)
    if (!archived.ok) warnings.push(`roadmap archive failed: ${archived.error ?? "unknown error"}`)
    warnings.push(...archived.warnings)
    const committed = commitReviewMetadata(root, message)
    if (!committed.ok) {
      warnings.push(`could not commit the audit result: ${committed.error ?? "unknown error"}`)
    } else if (committed.warning) warnings.push(committed.warning)
  }
}
