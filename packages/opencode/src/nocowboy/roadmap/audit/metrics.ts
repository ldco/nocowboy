// Durable per-project audit counters.

import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Global } from "@nocowboy/core/global"
import type { AuditMode } from "@/nocowboy/roadmap/audit-scope"
import type { AuditMetricsSnapshot } from "./types"

/**
 * Durable per-project audit counters. They are written to the harness data
 * directory (never into the repo), so a boundary's cost can be compared across
 * runs without dirtying the trunk.
 */
export interface AuditMetricTotals {
  runs: number
  fullRuns: number
  scopedRuns: number
  completionRuns: number
  totalDurationMs: number
  updatedAt: string
}

export function auditMetricsDir(): string {
  return process.env["NOCOWBOY_AUDIT_METRICS_DIR"] ?? path.join(Global.Path.data, "roadmap-audit-metrics")
}

function auditMetricsPath(root: string): string {
  return path.join(auditMetricsDir(), `${createHash("sha1").update(root).digest("hex").slice(0, 16)}.json`)
}

export function readAuditMetrics(root: string): AuditMetricTotals | undefined {
  try {
    const parsed = JSON.parse(readFileSync(auditMetricsPath(root), "utf8")) as Partial<AuditMetricTotals>
    const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0)
    return {
      runs: num(parsed.runs),
      fullRuns: num(parsed.fullRuns),
      scopedRuns: num(parsed.scopedRuns),
      completionRuns: num(parsed.completionRuns),
      totalDurationMs: num(parsed.totalDurationMs),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    }
  } catch {
    return undefined
  }
}

export function recordAuditMetrics(
  root: string,
  input: { mode: AuditMode; scopeSize: number; directives: number; durationMs: number },
): AuditMetricsSnapshot {
  const previous = readAuditMetrics(root) ?? {
    runs: 0,
    fullRuns: 0,
    scopedRuns: 0,
    completionRuns: 0,
    totalDurationMs: 0,
    updatedAt: "",
  }
  const totals: AuditMetricTotals = {
    runs: previous.runs + 1,
    fullRuns: previous.fullRuns + (input.mode === "full" ? 1 : 0),
    scopedRuns: previous.scopedRuns + (input.mode === "scoped" ? 1 : 0),
    completionRuns: previous.completionRuns + (input.mode === "completion" ? 1 : 0),
    totalDurationMs: previous.totalDurationMs + Math.max(0, input.durationMs),
    updatedAt: new Date().toISOString(),
  }
  try {
    mkdirSync(auditMetricsDir(), { recursive: true })
    writeFileSync(auditMetricsPath(root), JSON.stringify(totals))
  } catch {
    // Metrics are observability, never a reason to fail an audit.
  }
  return {
    scopeSize: input.scopeSize,
    directives: input.directives,
    durationMs: input.durationMs,
    runs: totals.runs,
    fullRuns: totals.fullRuns,
    scopedRuns: totals.scopedRuns,
    completionRuns: totals.completionRuns,
  }
}
