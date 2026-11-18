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
    const escalation = parseEscalation(item as Record<string, unknown>)
    if (escalation) out.push(escalation)
  }
  return out
}

const SEVERITIES = new Set(["P0", "P1", "P2"])

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function parseEscalation(record: Record<string, unknown>): Autopilot.OpenEscalation | undefined {
  const severity = record.severity as Autopilot.OpenEscalation["severity"] | undefined
  if (typeof record.id !== "string" || !severity || !SEVERITIES.has(severity)) return undefined
  const target = nonEmpty(record.target)
  // Rows written before projects were recorded carry no root: they stay local.
  const projectRoot = nonEmpty(record.projectRoot)
  return {
    id: record.id,
    severity,
    reason: typeof record.reason === "string" ? record.reason : "",
    ...(target ? { target } : {}),
    ...(projectRoot ? { projectRoot } : {}),
    ...(record.blocking === true ? { blocking: true } : {}),
  }
}

/**
 * The stop-gate predicate: a P0 routed to the human with `blocking: true`.
 * `shouldContinue` refuses to inject another turn while this holds — the loop
 * waits for a decision instead of spending tokens the answer may invalidate.
 */
export function hasBlockingEscalation(escalations: readonly Autopilot.OpenEscalation[]): boolean {
  return escalations.some((item) => item.severity === "P0" && item.blocking === true)
}
