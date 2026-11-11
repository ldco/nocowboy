/**
 * Open escalations as run input (ADR-015).
 *
 * An escalation is recorded work, not a badge: the run instruction names every
 * open one first, most severe first, and the agent must reproduce the cause and
 * close it with evidence. This module only reads and classifies; the rendering
 * lives in `Autopilot.escalationInstruction` so the wording is testable without
 * I/O.
 *
 * Best-effort by design: an unreadable store degrades to "no escalations", the
 * same degradation the handoff attachment already accepts. A broken memory
 * daemon must not stop a run.
 */
import { callTool } from "@/nocowboy/nutausik-client"
import type { Autopilot } from "./autopilot"

export async function readOpenEscalations(projectDir: string): Promise<Autopilot.OpenEscalation[]> {
  const result = await callTool("nutausik_escalation_list", { include_acked: false }, { projectDir })
  if (!result.ok) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(result.text)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: Autopilot.OpenEscalation[] = []
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    if (typeof record.id !== "string") continue
    if (record.severity !== "P0" && record.severity !== "P1" && record.severity !== "P2") continue
    out.push({
      id: record.id,
      severity: record.severity,
      reason: typeof record.reason === "string" ? record.reason : "",
      ...(typeof record.target === "string" && record.target.length > 0 ? { target: record.target } : {}),
      ...(record.blocking === true ? { blocking: true } : {}),
    })
  }
  return out
}

/**
 * The stop-gate predicate: a P0 routed to the human with `blocking: true`.
 * `shouldContinue` refuses to inject another turn while this holds — the loop
 * waits for a decision instead of spending tokens the answer may invalidate.
 */
export function hasBlockingEscalation(escalations: readonly Autopilot.OpenEscalation[]): boolean {
  return escalations.some((item) => item.severity === "P0" && item.blocking === true)
}
