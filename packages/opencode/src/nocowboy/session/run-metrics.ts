/**
 * Metrics sink for the active roadmap run. Kept out of `session/prompt.ts` so
 * the prompt module stays within the structure ratchet.
 */
import { Autopilot } from "@/nocowboy/session/autopilot"
import type { Goal } from "@/nocowboy/session/goal"
import { createFileMetricsSink } from "@/nocowboy/roadmap/metrics"

/** Metrics sink for the active roadmap run, or undefined outside one. */
export function roadmapMetrics(root: string, goal: Goal | undefined) {
  const runId = Autopilot.metricsRunId(goal)
  return runId ? createFileMetricsSink({ root, run: runId }) : undefined
}
