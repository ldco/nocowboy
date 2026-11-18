import { remediationSteps, type FailedDirective, type RemediationAgent } from "@/nocowboy/roadmap/remediation"
import type { RoadmapSummary } from "./summary"
import { batch } from "./pool"

/**
 * Routing for an audit failure. One line per repair step, in order, with the
 * exact evidence. The auto agent dispatches the agents; it does not decide
 * the plan from prose. A failure without a plan is exactly the "report and
 * forget" behaviour this exists to kill.
 */
export function remediationInstruction(
  remediations: Array<{
    id: string
    kind?: string
    agents: string[]
    reason: string
    why?: string
    attempts: number
    failed?: FailedDirective[]
  }>,
): string {
  if (remediations.length === 0) return ""
  const lines = ["REMEDIATION REQUIRED — completion-audit failed; fix these before starting any new item:"]
  for (const item of remediations) {
    lines.push(`- ${item.id} (attempt ${item.attempts}/3): ${item.reason}${item.why ? ` — ${item.why}` : ""}`)
    const steps = remediationSteps(
      {
        kind: item.kind === "human" ? "human" : "machine",
        agents: item.agents as RemediationAgent[],
        failed: item.failed ?? [],
        reason: item.reason,
      },
      item.attempts,
    )
    for (const step of steps) lines.push(`  ${step}`)
  }
  lines.push(
    "If the item has no worktree (an audit re-opened a merged item), start one with worktree(action=\"start\", id=\"<item>\") and run every step there. Never edit the trunk for an audit repair.",
    "Each worker must commit a WIP checkpoint (its own files only) after every green fast gate and before a full gate; an interrupted attempt must leave its work on the item branch, not only in the working tree.",
    "For a budget/reality failure, the inner loop is the single failing directive (one route/spec); run the full gate once before review.",
    "If a task returns interrupted or \"Tool execution aborted\", resume it (task_id, or re-call task in the same worktree/directory — the harness records and resumes it). Never dispatch a second worker for an item that already has one.",
    'Dispatch every step with directory="<the item\'s worktree>"; the same worker/reviewer sessions are resumed by task_id. The reviewer PASS is recorded with worktree(action="approve") — which refuses unless the reviewer ran in that worktree — then the harness finishes. Do not start a new batch while any remediation is unresolved.',
  )
  return lines.join("\n")
}

/**
 * Routing for blocked work. Blocked is unresolved critical work, never
 * archived history: the conductor must resolve the blocker before starting
 * anything else. The unmet dependencies are the concrete work; with none, the
 * blocker is a decision/spec gap that needs an architect/planner.
 */
export function blockedInstruction(summary: RoadmapSummary): string {
  if (summary.blocked.length === 0) return ""
  const escalated = new Set(summary.escalated ?? [])
  const awaitingHuman = summary.blocked.filter((id) => escalated.has(id))
  const actionableBlockers = summary.blocked.filter((id) => !escalated.has(id))
  const lines = ["BLOCKED WORK — unresolved critical items, NOT history (never archive or ignore them):"]
  for (const id of summary.blocked) {
    const unmet = summary.blockedUnmet[id] ?? []
    if (escalated.has(id)) {
      lines.push(`- ${id}: ESCALATED — waiting for a human; the harness must not retry it the same way`)
      continue
    }
    lines.push(
      unmet.length > 0
        ? `- ${id}: unmet dependencies: ${unmet.join(", ")}`
        : `- ${id}: no unfinished dependency — needs a decision/spec`,
    )
  }
  if (summary.unblock.length > 0) {
    lines.push(`Startable dependencies that unblock them: ${summary.unblock.join(", ")}.`)
  }
  if (actionableBlockers.length > 0) {
    lines.push(
      "Do NOT start unrelated planned work. Work the startable dependencies first; when they are done, move the blocked item back to `planned` and build it.",
      "If a blocked item has no unfinished dependency, dispatch architect/planner to produce the missing decision/spec and a runnable verify directive. Only a human decision may leave it blocked.",
    )
  }
  if (awaitingHuman.length > 0) {
    lines.push(
      `Escalated items (${awaitingHuman.join(", ")}) are the human's move, not a reason to idle: continue the rest of the roadmap and leave them blocked.`,
    )
  }
  return lines.join("\n")
}
