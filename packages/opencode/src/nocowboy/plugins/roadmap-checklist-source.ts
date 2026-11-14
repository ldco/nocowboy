// Filesystem edge of the sidebar roadmap checklist.
//
// The model (`roadmap-checklist-model.ts`) is pure; this module is the only
// place that touches the project. Reading goes through `readRoadmapMerged`
// (active + archived features), so a feature that just finished is visible as
// done even after `archiveTerminalFeatures` moved it out of `docs/roadmap.json`.
//
// "Mark done" goes through `markFeatureDone`, the same terminal -> archive path
// a finished task worktree uses. It is not a local hide: the roadmap file and
// the finished archive are the record.

import { existsSync, readdirSync } from "node:fs"
import path from "node:path"
import {
  markFeatureDone,
  readRoadmapMerged,
  roadmapReadStamp,
  type MarkDoneResult,
} from "@/nocowboy/roadmap/archive"
import { WORKTREE_DIR } from "@/nocowboy/roadmap/task-worktree"
import {
  buildChecklist,
  type RoadmapChecklist,
  type RoadmapGoalOverlay,
} from "./roadmap-checklist-model"

export interface RoadmapChecklistRead {
  checklist?: RoadmapChecklist
  error?: string
}

/**
 * Item ids that currently have a task worktree on disk.
 *
 * This is the ground truth for parallel work: a worker owning
 * `.nocowboy/worktrees/<id>` is in flight whether or not the roadmap row has
 * been flipped to `in_progress` yet. A directory without a `.git` marker is a
 * crash remnant (`mkdir` before `git worktree add`) and is not reported, so a
 * stale folder never shows up as a phantom worker.
 *
 * Cheap on purpose: it lists one directory and stats one entry per item, which
 * is fine at the 2s polling cadence. `git worktree list` would spawn a process
 * on every refresh for the same information.
 */
/**
 * A worktree is "running" only when a worker or reviewer session was recorded
 * for it.
 *
 * A directory with `.git` is not evidence of work: a crashed `start` (mkdir,
 * `git worktree add`, then a dead process) leaves exactly that, and the sidebar
 * showed "in progress 1" for a worktree nobody was working in (PM4, 2026-11-14).
 * The session record is written when an agent is actually dispatched, so it is
 * the honest signal; the item itself still shows its roadmap status.
 */
function hasWorkerSession(root: string, item: string): boolean {
  const sessions = path.join(root, WORKTREE_DIR, ".sessions")
  let entries: string[]
  try {
    entries = readdirSync(sessions)
  } catch {
    return false
  }
  const prefix = `${item}.`
  return entries.some((entry) => entry.startsWith(prefix) && entry.endsWith(".id"))
}

export function readRunningWorktrees(root: string): string[] {
  const directory = path.join(root, WORKTREE_DIR)
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
  const running: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (!existsSync(path.join(directory, entry.name, ".git"))) continue
    if (!hasWorkerSession(root, entry.name)) continue
    running.push(entry.name)
  }
  return running
}

/**
 * Read the merged roadmap and build the view. Never throws: a missing or
 * unreadable roadmap degrades to an error the UI can hide.
 *
 * `running` defaults to the task worktrees in this project so every parallel
 * worker is shown as "in progress", not only the single goal stage.
 */
/** Bound on cached views: two surfaces per project, a handful of projects. */
const CHECKLIST_CACHE_LIMIT = 16

/**
 * Built views, keyed by the exact inputs that produced them.
 *
 * The parse cache in `archive.ts` stops an unchanged roadmap from being
 * re-parsed, but `buildChecklist` still folds every feature into fresh rows on
 * every tick — the remaining ~0.3 MB of garbage per tick measured on 2026-11-12.
 * The view is a pure function of the roadmap files plus the goal overlay, the
 * hidden set and the running set, so it is cached under exactly those inputs.
 *
 * Keyed by the whole input tuple, not by root: two surfaces read the same root
 * with different inputs (the shell has no goal overlay, the tab has one), and a
 * single entry per root would miss on every alternation. The returned object is
 * read-only; a mutation must not be written back.
 */
const checklistCache = new Map<string, RoadmapChecklistRead>()

/** Drop cached views. Tests that rewrite a file with an identical stamp use it. */
export function resetRoadmapChecklistCache(): void {
  checklistCache.clear()
}

function checklistKey(
  root: string,
  overlay: RoadmapGoalOverlay | undefined,
  hidden: readonly string[],
  running: readonly string[],
): string {
  // Explicit field order: a caller-built object must not miss the cache because
  // its keys were assigned in a different order.
  const goal = overlay
    ? [overlay.roadmap ?? null, overlay.stage ?? null, (overlay.items ?? []).map((item) => [item.id, item.status])]
    : null
  return JSON.stringify([roadmapReadStamp(root), goal, hidden, running])
}

export function readRoadmapChecklist(
  root: string,
  overlay?: RoadmapGoalOverlay,
  hidden: Iterable<string> = [],
  running: Iterable<string> = readRunningWorktrees(root),
): RoadmapChecklistRead {
  const hiddenList = [...hidden].sort()
  const runningList = [...running].sort()
  const key = checklistKey(root, overlay, hiddenList, runningList)
  const cached = checklistCache.get(key)
  if (cached) return cached

  const merged = readRoadmapMerged(root)
  if (merged.error || !merged.data) {
    // An unreadable roadmap is an error, not a view: do not cache it, so fixing
    // the file is visible on the next tick.
    return { error: merged.error ?? "roadmap unavailable" }
  }
  const value: RoadmapChecklistRead = {
    checklist: buildChecklist(merged.data.features ?? [], overlay, hiddenList, runningList),
  }
  if (checklistCache.size >= CHECKLIST_CACHE_LIMIT) {
    const oldest = checklistCache.keys().next().value
    if (oldest !== undefined) checklistCache.delete(oldest)
  }
  checklistCache.set(key, value)
  return value
}

/**
 * The sidebar's advance action. Without a passing audit the write is downgraded
 * to `merged` (the code is in the trunk, awaiting completion-audit; the result says so
 * via `deferred`); only an item already
 * covered by a passing audit becomes terminal and is archived. The next read
 * (the component polls) shows it under "На проверке" or "✓ done N".
 */
export function markRoadmapItemDone(root: string, id: string): MarkDoneResult {
  return markFeatureDone(root, id)
}
