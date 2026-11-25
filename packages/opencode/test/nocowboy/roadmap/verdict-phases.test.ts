// The run report must see the reviewer's verdict.
//
// Measured failure this pins (2026-11-25): eight items merged with full
// merge-audit proofs, while `roadmap metrics` printed `review 0 done`,
// `approve 0`, `items 0 completed` and "review quality: 0 approvals". The
// verdict tool wrote the review section and the review-quality log but recorded
// no phase, so the report contradicted the artifacts — an operator reading it
// concludes the run approved nothing.

import { describe, expect, it } from "bun:test"
import {
  createMetricsSink,
  newItemMetrics,
  verdictPhaseUpdates,
  type ItemMetrics,
  type ItemMetricsStore,
} from "@/nocowboy/roadmap/metrics"

function memoryStore(): { store: ItemMetricsStore; runs: Map<string, ItemMetrics[]> } {
  const runs = new Map<string, ItemMetrics[]>()
  return {
    runs,
    store: {
      loadRun: (run) => runs.get(run) ?? [],
      saveRun: (run, items) => {
        runs.set(run, [...items])
      },
      listRuns: () => [...runs.keys()],
    },
  }
}

function record(verdict: "APPROVED" | "REJECTED"): ItemMetrics {
  const { store, runs } = memoryStore()
  const run = "run-verdict-phases"
  const sink = createMetricsSink({ run, store, now: () => 1_700_000_000_000 })
  for (const update of verdictPhaseUpdates(verdict)) sink.record({ ...update, item: "ds-44" })
  const items = runs.get(run) ?? [newItemMetrics(run, "ds-44")]
  return items[0]
}

describe("verdictPhaseUpdates", () => {
  it("an approval closes the review phase and records approve", () => {
    const updates = verdictPhaseUpdates("APPROVED")
    expect(updates.map((u) => u.phase)).toEqual(["review", "approve"])
    expect(updates.every((u) => u.state === "done")).toBe(true)
  })

  it("a rejection fails the review phase and sends the row back to work", () => {
    const [update] = verdictPhaseUpdates("REJECTED")
    expect(update.phase).toBe("review")
    expect(update.state).toBe("failed")
    expect(update.status).toBe("in_progress")
    expect(update.blockedReason).toContain("rejected")
  })
})

describe("the metrics sink records the verdict", () => {
  it("an approval is visible as review done and approve done", () => {
    const item = record("APPROVED")
    expect(item.phases.review.state).toBe("done")
    expect(item.phases.approve.state).toBe("done")
    expect(item.status).toBe("in_review")
  })

  it("a rejection is visible as a failed review, not as silence", () => {
    const item = record("REJECTED")
    expect(item.phases.review.state).toBe("failed")
    expect(item.phases.approve.state).toBe("not_run")
    expect(item.status).toBe("in_progress")
    expect(item.blockedReason).toContain("rejected")
  })
})
