import { readRoadmapMerged } from "@/nocowboy/roadmap/archive"
import { EMPTY_ROADMAP, type RoadmapSummary } from "./summary"
import { roadmapSummaryFrom } from "./summary-parse"
import { withDeclaredZones } from "./zones"

/**
 * Best-effort read of the project roadmap. Never throws: a missing or
 * unreadable file degrades to "no known roadmap" so a run without one still
 * works (same degradation as ADR-005).
 */
export async function readRoadmap(root: string): Promise<RoadmapSummary> {
  // Active + finished: progress and the audit baseline count the whole
  // history, so archiving done features cannot rewind the run.
  const merged = readRoadmapMerged(root)
  if (merged.error || !merged.data) return EMPTY_ROADMAP
  return withDeclaredZones(root, roadmapSummaryFrom(merged.data), merged.data)
}
