// Run meta and append-only event log for crash recovery.
//
// A killed run (timeout 124, watchdog 125/143, OOM 137) leaves worktrees and
// task branches behind. The next run records the cleanup in two durable places:
// `.nocowboy/run/meta.json` (`repair: cleaned`) and `.nocowboy/run/events.jsonl`
// (one JSON object per line, appended so a crash cannot truncate history).

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

export type RepairState = "cleaned" | "none" | "skipped"

export interface RunRepairEvent {
  type: "repair"
  repair: "cleaned"
  at: string
  worktrees: string[]
  branches: string[]
  orphanDirs: string[]
  trunkDirty: string[]
  warnings: string[]
}

export interface RunRecoveryResult {
  ok: boolean
  cleaned: boolean
  repair: RepairState
  worktrees: string[]
  branches: string[]
  orphanDirs: string[]
  trunkDirty: string[]
  warnings: string[]
  metaPath: string
  eventsPath: string
  error?: string
}

export function runStateDir(root: string): string {
  return path.join(root, ".nocowboy", "run")
}

export function runMetaPath(root: string): string {
  return path.join(runStateDir(root), "meta.json")
}

export function runEventsPath(root: string): string {
  return path.join(runStateDir(root), "events.jsonl")
}

export function readRunMeta(root: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(runMetaPath(root), "utf8"))
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function readRunEvents(root: string): RunRepairEvent[] {
  const file = runEventsPath(root)
  if (!existsSync(file)) return []
  const events: RunRepairEvent[] = []
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line) as Partial<RunRepairEvent>
      if (parsed && parsed.type === "repair" && parsed.repair === "cleaned") events.push(parsed as RunRepairEvent)
    } catch {
      // A torn last line after a kill must not hide earlier repair records.
    }
  }
  return events
}

function mergeMeta(root: string, patch: Record<string, unknown>): void {
  const file = runMetaPath(root)
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ ...readRunMeta(root), ...patch }, null, 2)}\n`, "utf8")
  renameSync(tmp, file)
}

export function recordRepair(
  root: string,
  details: Omit<RunRepairEvent, "type" | "repair" | "at">,
  at = new Date().toISOString(),
): RunRepairEvent {
  const event: RunRepairEvent = { type: "repair", repair: "cleaned", at, ...details }
  mergeMeta(root, { repair: "cleaned", repairAt: at })
  const file = runEventsPath(root)
  mkdirSync(path.dirname(file), { recursive: true })
  appendFileSync(file, `${JSON.stringify(event)}\n`, "utf8")
  return event
}
