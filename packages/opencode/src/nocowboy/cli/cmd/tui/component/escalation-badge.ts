/**
 * Pure view-model for the open-escalation badge.
 *
 * Kept out of the Solid component so the formatting contract (counts, ordering,
 * worst severity) is testable without a renderer.
 */
export type EscalationSeverity = "P0" | "P1" | "P2"

export type EscalationView = {
  id: string
  severity: EscalationSeverity
  reason: string
  target: string
}

const RANK: Record<EscalationSeverity, number> = { P0: 0, P1: 1, P2: 2 }

export function isSeverity(value: unknown): value is EscalationSeverity {
  return value === "P0" || value === "P1" || value === "P2"
}

/** Parse the JSON returned by `nutausik_escalation_list`, dropping malformed rows. */
export function parseOpenEscalations(raw: string): EscalationView[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) return []
  const out: EscalationView[] = []
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    if (typeof record.id !== "string" || !isSeverity(record.severity)) continue
    out.push({
      id: record.id,
      severity: record.severity,
      reason: typeof record.reason === "string" ? record.reason : "",
      target: typeof record.target === "string" ? record.target : "",
    })
  }
  return out
}

/**
 * One-line badge for open escalations. Undefined means "nothing to show", not
 * "zero": the row disappears instead of claiming the system is clean.
 */
export function escalationBadge(
  open: readonly EscalationView[],
): { text: string; severity: EscalationSeverity } | undefined {
  if (open.length === 0) return undefined
  const counts: Record<EscalationSeverity, number> = { P0: 0, P1: 0, P2: 0 }
  for (const item of open) counts[item.severity]++
  const severity = open.reduce<EscalationSeverity>(
    (worst, item) => (RANK[item.severity] < RANK[worst] ? item.severity : worst),
    "P2",
  )
  const parts = (["P0", "P1", "P2"] as const)
    .filter((level) => counts[level] > 0)
    .map((level) => `${level} ${counts[level]}`)
  return {
    text: `${open.length} open · ${parts.join(" · ")}`,
    severity,
  }
}
