// Open worktrees that block the completion audit.

import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"
import { normalizeStatus } from "@/nocowboy/roadmap/status"
import { readRoadmapFile } from "./paths"

/**
 * Open task worktrees that are not merged/done. Their items are unfinished
 * work: completion-audit must wait until they are resumed and finished.
 */
export async function worktreesBlockingAudit(root: string): Promise<string[]> {
  const listed = await TaskWorktree.status({ root })
  if (!listed.ok) return []
  // `status` reconciles, so read the plan AFTER it: a worktree whose item was
  // just returned from a false `merged` to `in_progress` must block the audit.
  const fresh = readRoadmapFile(root)
  const features = (fresh.error ? undefined : (fresh.json as { features?: unknown }))?.features
  const statusById = new Map<string, string | undefined>()
  if (Array.isArray(features)) {
    for (const feature of features) {
      if (!feature || typeof feature !== "object") continue
      const id = (feature as { id?: unknown }).id
      if (typeof id !== "string") continue
      statusById.set(id, normalizeStatus((feature as { status?: unknown }).status))
    }
  }
  return listed.items
    .filter((item) => {
      const status = statusById.get(item.id)
      if (status && ["merged", "done", "abandoned", "removed", "cancelled"].includes(status)) return false
      return true
    })
    .map((item) => item.id)
}
