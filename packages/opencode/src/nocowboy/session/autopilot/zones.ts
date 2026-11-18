import { previousChangedPaths, readDeclaredZone } from "@/nocowboy/roadmap/touch-map"
import type { RoadmapSummary } from "./summary"

/**
 * Attach each actionable item's declared zone: the ticket's files/subsystem
 * plus what the previous touch map says the item actually changed. Best-effort
 * by design — an unreadable ticket contributes nothing, it never stops a run.
 */
export function withDeclaredZones(root: string, summary: RoadmapSummary, data: { features?: Array<{ id?: unknown; source?: unknown }> }): RoadmapSummary {
  if (!summary.hasFeatures || summary.actionable.length === 0) return summary
  const sources = new Map<string, string>()
  for (const feature of data.features ?? []) {
    if (typeof feature?.id === "string" && typeof feature.source === "string") sources.set(feature.id, feature.source)
  }
  const previous = previousChangedPaths(root)
  const zones: Record<string, string[]> = {}
  // Only the items a batch could actually start need a zone: an item that is
  // not ready cannot be compared at selection, and reading every ticket in a
  // large roadmap would add I/O to every turn for no decision.
  for (const id of new Set([...summary.ready, ...summary.unblock])) {
    const zone = new Set<string>(previous[id] ?? [])
    for (const file of readDeclaredZone(root, sources.get(id))) zone.add(file)
    if (zone.size > 0) zones[id] = [...zone].sort()
  }
  if (Object.keys(zones).length === 0) return summary
  return { ...summary, zones }
}

/**
 * The deterministic stage instruction carried by every continuation. It
 * encodes the review gate at the harness level: while a roadmap item is
 * `in_progress`, the run must finish and get it reviewed before starting
 * another one.
 */
/**
 * React to a stage that never changes across continuations. A run that keeps
 * working the same in-progress stage turn after turn is either legitimately
 * large or stuck; after STALL_ESCALATE the run is warned to make a decision,
 * and after STALL_STOP the harness stops injecting so it cannot burn tokens
 * forever on a wedged stage.
 */
