import { createFileMetricsSink } from "./metrics"
import { verdictPhaseUpdates } from "./verdict-phases"

/** Records the review/approve phases a verdict implies for the run report. */
export function recordVerdictPhases(
  root: string,
  run: string | undefined,
  feature: string,
  verdict: "APPROVED" | "REJECTED",
): void {
  if (!run) return
  const sink = createFileMetricsSink({ root, run })
  for (const update of verdictPhaseUpdates(verdict)) sink.record({ ...update, item: feature })
}
