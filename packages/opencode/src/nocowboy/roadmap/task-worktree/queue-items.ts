import type { BatchReviewItem } from "@/nocowboy/audit/batch-review"
import { readFeatureStatus, readRoadmapMerged } from "../archive"
import { compileVerifyTier } from "../verify-tier"
import { readDeclaredZone } from "../touch-map"
import { readReviewSection } from "../merge-artifact"
import { declaredDependencies } from "./declared-dependencies"
import type { QueueItemChanges } from "./queue-changes"

/**
 * Assemble the batch-review items: the item's diff and changed files, its
 * declared zone/dependencies, its AC and verify directives, the findings its
 * own review recorded, and the contracts its diff touches. No model runs here;
 * this is the deterministic half of `batch-review`.
 */
export function queueBatchItems(
  root: string,
  ids: string[],
  changes: Map<string, QueueItemChanges>,
): { ok: true; items: BatchReviewItem[] } | { ok: false; error: string } {
  const roadmap = readRoadmapMerged(root)
  const features = new Map<string, unknown>()
  for (const feature of roadmap.data?.features ?? []) {
    if (typeof feature?.id === "string") features.set(feature.id, feature)
  }
  const items: BatchReviewItem[] = []
  for (const id of ids) {
    const change = changes.get(id)
    if (!change) return { ok: false, error: `no diff was collected for "${id}"` }
    const feature = features.get(id)
    const record = feature && typeof feature === "object" ? (feature as Record<string, unknown>) : undefined
    const source = typeof record?.source === "string" ? record.source : undefined
    const acceptance = Array.isArray(record?.acceptance_criteria)
      ? (record.acceptance_criteria as unknown[]).filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
      : []
    const compiled = compileVerifyTier(feature, "stage")
    const verify = compiled.ok ? compiled.commands.map((command) => command.cmd) : []
    const review = readReviewSection(root, id)
    const firstPath = change.changed[0]
    const findings =
      review.ok && firstPath
        ? [
            ...review.section.ac
              .filter((entry) => entry.status !== "pass")
              .map((entry) => ({ path: firstPath, line: 1, message: `AC ${entry.id} (${entry.status}): ${entry.evidence}` })),
            ...review.section.checks
              .filter((entry) => entry.status !== "pass")
              .map((entry) => ({ path: firstPath, line: 1, message: `check ${entry.id} (${entry.status}): ${entry.evidence}` })),
          ]
        : []
    items.push({
      id,
      ...(typeof record?.title === "string" ? { title: record.title } : {}),
      changed: change.changed,
      declared: readDeclaredZone(root, source),
      dependsOn: declaredDependencies(feature),
      acceptanceCriteria: acceptance,
      verify,
      findings,
      diff: change.diff,
      contracts: change.contracts,
    })
  }
  return { ok: true, items }
}
