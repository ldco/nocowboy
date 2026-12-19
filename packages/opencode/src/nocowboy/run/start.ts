// Run-start hook: recover crash leftovers, then reconcile landed-but-unrecorded
// merges. Called from the roadmap run preflight and resume preparation so the
// conductor always starts on a clean base with an accurate plan.

import { reconcile } from "../roadmap/task-worktree/reconcile-entry"
import type { ReconcileResult } from "../roadmap/task-worktree/reconcile"
import type { WorktreeRunOptions } from "../roadmap/worktree-runner"
import { recoverRun } from "./recovery"

export { recoverRun } from "./recovery"
export { readRunEvents, readRunMeta, runEventsPath, runMetaPath } from "./state"
export type { RepairState, RunRecoveryResult, RunRepairEvent } from "./state"

export async function recoverAndReconcile(root: string, options: WorktreeRunOptions = {}): Promise<ReconcileResult> {
  const recovered = await recoverRun({ ...options, root })
  if (!recovered.ok) {
    return {
      ok: false,
      unrecorded: [],
      repaired: [],
      reverted: [],
      proven: [],
      warnings: [...recovered.warnings, recovered.error ?? "run recovery failed"],
    }
  }
  const reconciled = await reconcile({ ...options, root, repair: true })
  const prefix = recovered.warnings.map((warning) => `run recovery: ${warning}`)
  if (prefix.length > 0) reconciled.warnings.unshift(...prefix)
  return reconciled
}
