/**
 * Phase-cost store — the single in-memory collector plus a best-effort JSON
 * sink. Pure aggregation lives in `phase-cost.ts`; this module owns the shared
 * instance and the disk writes (`JSONL` event stream + atomic `stats.json`).
 *
 * Metrics are non-critical: every write is best-effort and never throws to the
 * caller — a broken sink must not stop an autopilot run (the same degradation
 * rule as `session-metrics.ts`).
 */

import { appendFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "os"
import { join } from "path"
import { PhaseCostCollector, type Phase, type PhaseTokens } from "./phase-cost"

const collector = new PhaseCostCollector()

function devDir(): string {
  return join(homedir(), ".local", "share", "nocowboy", "dev")
}

export function recordPhase(input: { phase: Phase; tokens: PhaseTokens; item?: string; calls?: number; wallMs?: number }): void {
  try {
    collector.record(input)
    flush()
  } catch {
    // metrics are non-critical
  }
}

export function snapshotPhaseCost() {
  return collector.snapshot()
}

function flush(): void {
  try {
    const dir = devDir()
    mkdirSync(dir, { recursive: true })
    const snap = collector.snapshot()
    const line = JSON.stringify({ at: Date.now(), phases: snap.phases, items: snap.items }) + "\n"
    appendFileSync(join(dir, "phase-cost.jsonl"), line, "utf-8")

    const target = join(dir, "stats.json")
    const tmp = `${target}.tmp`
    writeFileSync(tmp, JSON.stringify({ at: Date.now(), phases: snap.phases, items: snap.items }, null, 2), "utf-8")
    renameSync(tmp, target)
  } catch {
    // ignore — never break the run over metrics
  }
}

export function phaseCostDir(): string {
  return devDir()
}

export function phaseCostExists(): boolean {
  return existsSync(join(devDir(), "stats.json"))
}