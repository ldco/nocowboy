import type { DevModeIo, DevModeStats } from "./session-metrics"

function validTotals(totals: Partial<DevModeStats>["totals"]): boolean {
  if (!totals) return false
  if (typeof totals.turns !== "number") return false
  if (typeof totals.toolCalls !== "number") return false
  if (typeof totals.successfulToolCalls !== "number") return false
  if (typeof totals.successRate !== "number") return false
  if (!totals.outcomes) return false
  return typeof totals.outcomes === "object"
}

function validStatsShape(parsed: Partial<DevModeStats> | undefined): boolean {
  if (!parsed) return false
  if (parsed.version !== 1) return false
  if (!validTotals(parsed.totals)) return false
  if (typeof parsed.jsonlBytes !== "number") return false
  if (!parsed.families || typeof parsed.families !== "object" || Array.isArray(parsed.families)) return false
  return Array.isArray(parsed.recentParseErrors)
}

export function readStatsFile(file: string, io: DevModeIo): DevModeStats | undefined {
  try {
    if (!io.existsSync(file)) return undefined
    const parsed = JSON.parse(io.readFileSync(file, "utf8")) as Partial<DevModeStats>
    if (!validStatsShape(parsed)) return undefined
    return parsed as DevModeStats
  } catch {
    return undefined
  }
}
