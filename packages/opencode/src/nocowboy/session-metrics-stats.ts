import type { DevModeOutcome } from "@nocowboy/telemetry"

export type DevModeTurnSignals = {
  /** `tool-input-start` events: the model began emitting tool arguments. */
  starts: number
  /** `tool-call` events: arguments parsed into a call. */
  calls: number
  /** Calls the AI SDK flagged `invalid` (unparseable / unknown tool). */
  invalidCalls: number
  /** Calls that parsed but failed during execution. */
  failedCalls: number
  /** `tool-result` events observed before the step ended. */
  results: number
  /** `tool-output-denied` events (user/permission rejected the call). */
  denied: number
}

export type DevModeParseError = {
  time: number
  providerID: string
  modelID: string
  family: string
  tool?: string
  error: string
}

export type DevModeOutcomeCounts = {
  clean: number
  loose: number
  "no-call": number
  malformed: number
}

export type DevModeAggregate = {
  turns: number
  toolCalls: number
  successfulToolCalls: number
  /** successfulToolCalls / toolCalls, 0 when no calls were made. */
  successRate: number
  outcomes: DevModeOutcomeCounts
}

export type DevModeStats = {
  version: 1
  updatedAt: number | null
  /** Size of events.jsonl after the last aggregate; a mismatch triggers rebuild. */
  jsonlBytes: number
  totals: DevModeAggregate
  families: Record<string, DevModeAggregate>
  recentParseErrors: DevModeParseError[]
}

export type DevModeTurnEvent = {
  type: "turn"
  time: number
  sessionID: string
  providerID: string
  modelID: string
  family: string
  outcome: DevModeOutcome
  toolCalls: number
  successfulToolCalls: number
  failedToolCalls: number
  parseErrors: { tool?: string; error: string }[]
}

/** Minimal filesystem surface so tests can simulate an interrupted write. */
export type DevModeIo = {
  mkdirSync(dir: string, options: { recursive: true }): void
  appendFileSync(file: string, data: string): void
  readFileSync(file: string, encoding: "utf8"): string
  writeFileSync(file: string, data: string): void
  renameSync(from: string, to: string): void
  statSync(file: string): { size: number }
  existsSync(file: string): boolean
  rmSync(file: string, options?: { force?: boolean }): void
}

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
