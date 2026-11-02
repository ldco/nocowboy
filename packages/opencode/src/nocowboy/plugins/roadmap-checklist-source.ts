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

import {
  markFeatureDone,
  readRoadmapMerged,
  type MarkDoneResult,
} from "@/nocowboy/roadmap/archive"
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
 * Read the merged roadmap and build the view. Never throws: a missing or
 * unreadable roadmap degrades to an error the UI can hide.
 */
export function readRoadmapChecklist(
  root: string,
  overlay?: RoadmapGoalOverlay,
  hidden: Iterable<string> = [],
): RoadmapChecklistRead {
  const merged = readRoadmapMerged(root)
  if (merged.error || !merged.data) return { error: merged.error ?? "roadmap unavailable" }
  return { checklist: buildChecklist(merged.data.features ?? [], overlay, hidden) }
}

/**
 * The sidebar's "mark done" action. Writes the terminal status and archives it;
 * the next read (the component polls) sees the feature under "✓ done N".
 */
export function markRoadmapItemDone(root: string, id: string): MarkDoneResult {
  return markFeatureDone(root, id)
}
