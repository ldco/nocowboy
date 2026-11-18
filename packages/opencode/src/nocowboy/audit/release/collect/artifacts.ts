// Artifacts a run observed, for the quality gate's artifact hook.

import type { ArtifactMeasurement } from "../../quality-gate"
import type { AuditWorkflowResult } from "../../workflow"

export function workflowArtifacts(workflow: AuditWorkflowResult): ArtifactMeasurement[] {
  const artifacts: ArtifactMeasurement[] = []
  for (const row of workflow.rustGui ?? []) {
    artifacts.push({
      scope: `rust-gui ${row.target}`,
      measured: row.status === "checked",
      note: row.reason ?? "bundle, installer or signing step present",
    })
  }
  for (const row of workflow.stacks.coverage) {
    if (!row.id.endsWith("-native-build")) continue
    artifacts.push({
      scope: `mobile ${row.id}`,
      measured: row.status === "checked",
      note: row.reason ?? row.status,
    })
  }
  return artifacts
}
