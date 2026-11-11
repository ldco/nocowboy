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
export function readRoadmapChecklist(
  root: string,
  overlay?: RoadmapGoalOverlay,
  hidden: Iterable<string> = [],
  running: Iterable<string> = readRunningWorktrees(root),
): RoadmapChecklistRead {
  const merged = readRoadmapMerged(root)
  if (merged.error || !merged.data) return { error: merged.error ?? "roadmap unavailable" }
  return { checklist: buildChecklist(merged.data.features ?? [], overlay, hidden, running) }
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
