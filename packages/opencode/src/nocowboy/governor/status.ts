// Human-readable run status for the resource governor.
//
// "Width 8 feels slow" is not diagnosable from a spinner. The status line names
// what actually limits the run: occupied heavy slots, the heavy queue and its
// wait, provider concurrency/token budget and any shared 429 cooldown, active
// e2e environment leases, and the machine load average. All values come from
// the same governors the runners use, so the report cannot drift from reality.

import os from "node:os"
import { environmentStats, type EnvironmentStats } from "./environment"
import { sharedHeavyGovernor, type HeavyGovernor } from "./heavy"
import { sharedProviderGovernor, type ProviderGovernor } from "./provider"
import type { SemaphoreStats } from "./semaphore"
import type { ProviderGovernorStats } from "./provider"

interface GovernorStatusSnapshot {
  heavy: SemaphoreStats
  provider: ProviderGovernorStats
  environment: EnvironmentStats
  load: number[]
}

interface GovernorStatusInput {
  heavy?: HeavyGovernor
  provider?: ProviderGovernor
  environment?: EnvironmentStats
  /** Defaults to `os.loadavg()`. */
  load?: number[]
}

function formatMs(ms: number): string {
  if (ms <= 0) return "0ms"
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ${Math.round(seconds % 60)}s`
}

export function governorStatusSnapshot(input: GovernorStatusInput = {}): GovernorStatusSnapshot {
  const heavy = input.heavy ?? sharedHeavyGovernor()
  const provider = input.provider ?? sharedProviderGovernor()
  return {
    heavy: heavy.stats(),
    provider: provider.stats(),
    environment: input.environment ?? environmentStats(),
    load: input.load ?? os.loadavg(),
  }
}

function heavyLines(stats: SemaphoreStats): string[] {
  const lines = [
    `  heavy commands: ${stats.active}/${stats.limit} slots busy, ${stats.queued} queued, ${stats.waitedCalls} call(s) waited ${formatMs(stats.totalWaitMs)}`,
  ]
  if (stats.queue.length > 0) {
    for (const entry of stats.queue) {
      lines.push(
        `  heavy queue: ${entry.item ? `[${entry.item}] ` : ""}${JSON.stringify(entry.label)} waiting ${formatMs(entry.waitingMs)}`,
      )
    }
  } else {
    lines.push("  heavy queue: —")
  }
  const recent = stats.waits.slice(-3)
  if (recent.length > 0) {
    lines.push(
      `  heavy recent: ${recent
        .map((sample) => `${sample.item ? `[${sample.item}] ` : ""}${JSON.stringify(sample.label)} waited ${formatMs(sample.waitMs)}`)
        .join("; ")}`,
    )
  }
  return lines
}

function providerLines(stats: ProviderGovernorStats): string[] {
  const lines = [
    `  provider: ${stats.active}/${stats.concurrency} calls, ${stats.queued} queued, ${stats.tokens}/${stats.capacity} tokens, ${stats.waitedCalls} call(s) waited ${formatMs(stats.totalWaitMs)}`,
  ]
  if (stats.queue.length > 0) {
    lines.push(
      `  provider queue: ${stats.queue
        .map((entry) => `${entry.provider ?? "any"} waiting ${formatMs(entry.waitingMs)}`)
        .join("; ")}`,
    )
  } else {
    lines.push("  provider queue: —")
  }
  if (stats.blockedMs > 0) {
    lines.push(`  provider cooldown: ${formatMs(stats.blockedMs)} remaining (429 storm stop)`)
  }
  if (stats.lastIncident) {
    const incident = stats.lastIncident
    lines.push(
      `  provider incidents: ${stats.incidents} recorded; last ${incident.provider} HTTP ${incident.status} at ${new Date(incident.at).toISOString()}${incident.exhausted ? " (retry budget exhausted)" : ""}`,
    )
  } else {
    lines.push("  provider incidents: none")
  }
  return lines
}

function environmentLines(stats: EnvironmentStats): string[] {
  const items = stats.items.length > 0 ? ` (${stats.items.join(", ")})` : ""
  return [`  e2e environment leases: ${stats.activeLeases} active${items}`]
}

export function renderGovernorStatus(input: GovernorStatusInput = {}): string {
  const snapshot = governorStatusSnapshot(input)
  return [
    "resource governor",
    ...heavyLines(snapshot.heavy),
    ...providerLines(snapshot.provider),
    ...environmentLines(snapshot.environment),
    `  load average: ${snapshot.load.map((value) => value.toFixed(2)).join(" ")}`,
  ].join("\n")
}
