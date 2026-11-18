// Keeping the NUTAUSIK board in step with the roadmap.

import { closeLinkedTask, reopenLinkedTask } from "@/nocowboy/roadmap/task-link"

/**
 * Keep the NUTAUSIK board in step with the roadmap.
 *
 * Promotion means the work no longer exists; leaving its task `active` turns the
 * sidebar into a wall of stale "in progress" rows. Re-opening a finished feature
 * (an audit regression) is the same boundary in reverse. Best-effort: a memory
 * outage is a warning, never a failed promotion.
 */
export async function syncLinkedTasks(input: {
  root: string
  closed?: readonly string[]
  reopened?: readonly string[]
  warnings: string[]
}): Promise<void> {
  for (const id of input.closed ?? []) {
    const result = await closeLinkedTask({
      root: input.root,
      featureId: id,
      reason: "feature promoted to done by completion-audit",
    })
    input.warnings.push(...result.warnings)
  }
  for (const id of input.reopened ?? []) {
    const result = await reopenLinkedTask({
      root: input.root,
      featureId: id,
      reason: "completion-audit found a regression in a finished feature",
    })
    input.warnings.push(...result.warnings)
  }
}
