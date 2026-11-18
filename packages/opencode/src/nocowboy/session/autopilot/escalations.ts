import path from "path"
import { shouldContinue } from "./policy"

/** The shape of an open escalation the run instruction needs (ADR-015). */
export interface OpenEscalation {
  id: string
  severity: "P0" | "P1" | "P2"
  reason: string
  target?: string
  blocking?: boolean
  /**
   * The repository the blocker belongs to. Absent on rows written before the
   * column existed; such a row is not marked as foreign either way.
   */
  projectRoot?: string
}

export const ESCALATION_RANK: Record<OpenEscalation["severity"], number> = { P0: 0, P1: 1, P2: 2 }

/** Both paths known and different: the blocker belongs to another checkout. */
export function isForeignEscalation(item: OpenEscalation, currentProject: string | undefined): boolean {
  if (!item.projectRoot || !currentProject) return false
  return normalizeProjectPath(item.projectRoot) !== normalizeProjectPath(currentProject)
}

/** A path comparison, not a filesystem probe: the renderer stays pure. */
export function normalizeProjectPath(value: string): string {
  const normalized = path.normalize(value.trim())
  return normalized.length > 1 ? normalized.replace(/[\\/]+$/, "") : normalized
}

/**
 * ADR-015: an open escalation is work, not a badge. It is delivered as the
 * first block of every run instruction, most severe first. The agent must
 * reproduce the cause and close it with evidence, or leave it open with the
 * exact missing decision — never close it by eyeball, never file a duplicate.
 *
 * A blocking P0 is the stop-gate owner: `shouldContinue` returns false before
 * this text is reached, so the loop waits instead of spending tokens on work
 * the answer may invalidate.
 */
export function escalationInstruction(escalations: readonly OpenEscalation[], currentProject?: string): string {
  if (escalations.length === 0) return ""
  const ordered = [...escalations].sort((a, b) => ESCALATION_RANK[a.severity] - ESCALATION_RANK[b.severity])
  const lines = [
    "<open-escalations>",
    `OPEN ESCALATIONS: ${ordered.length}. This is recorded blocker work, not a note: resolve it before starting new work.`,
  ]
  for (const item of ordered) {
    const foreign = isForeignEscalation(item, currentProject) ? ` [другой репозиторий: ${item.projectRoot}]` : ""
    lines.push(
      `- ${item.severity} ${item.id}${item.blocking ? " (blocking)" : ""}${item.target ? ` -> ${item.target}` : ""}${foreign}: ${item.reason}`,
    )
  }
  lines.push(
    "For each: REPRODUCE the cause first. Still broken -> fix it, then close with `nutausik_escalation_resolve` carrying the evidence (command output, commit SHA, re-check result). Already gone -> close with that same evidence. Never close without proof, and never file a duplicate of one you are working on.",
    "A blocking P0 stops the autonomous loop until a human acknowledges or resolves it. Do not start a new item while it is open.",
    "</open-escalations>",
  )
  return lines.join("\n")
}

/** The strong nudge injected once a stage looks stalled. */
export function escalationText(): string {
  return [
    "STALL WARNING: this stage has not changed for several turns.",
    "Decide now — either finish it (implement, test, reviewer-confirmed,",
    "worktree review → reviewer → finish → merged), mark it blocked with the exact missing piece,",
    "or /goal clear.",
    "Do not keep repeating the same step.",
  ].join("\n")
}
