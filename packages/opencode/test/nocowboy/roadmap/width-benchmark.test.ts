// Width benchmark: determinism, slot accounting, saturation and failure routing.
//
// The benchmark is a deterministic discrete-event model, so every assertion here
// is exact: no sleeps, no provider, no randomness at run time.

import { describe, expect, it } from "bun:test"
import {
  DEFAULT_BENCHMARK_WIDTHS,
  MIN_USEFUL_GAIN,
  WIDTH_BENCHMARK_ITEM_COUNT,
  buildSyntheticItemSet,
  decideCap,
  detectSaturation,
  itemSetHash,
  parseWidthList,
  recommendWidth,
  renderWidthMarkdown,
  renderWidthReport,
  runWidthBenchmark,
  runWidthBenchmarkCli,
  selectBatch,
  simulateWidth,
  type WidthRow,
} from "../../../src/nocowboy/roadmap/width-benchmark"
import { Autopilot } from "../../../src/nocowboy/session/autopilot"
import { DEFAULT_ROADMAP_PARALLEL, ROADMAP_PARALLEL_MAX } from "../../../src/nocowboy/session/goal"
import { PHASES, summarizeRun } from "../../../src/nocowboy/roadmap/metrics"

function summaryFor(ids: readonly string[]): Autopilot.RoadmapSummary {
  return {
    hasFeatures: true,
    inProgress: [],
    remaining: [...ids],
    inReview: [],
    merged: [],
    actionable: [...ids],
    ready: [...ids],
    done: 0,
    total: ids.length,
    blocked: [],
    blockedUnmet: {},
    unblock: [],
  }
}

function capture(): { io: { out: (text: string) => void; err: (text: string) => void }; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return { io: { out: (text) => out.push(text), err: (text) => err.push(text) }, out, err }
}

describe("synthetic item set", () => {
  it("is fixed for a seed: 20 items, stable hash, one deterministic verify failure", () => {
    const first = buildSyntheticItemSet()
    const second = buildSyntheticItemSet()
    expect(first).toHaveLength(WIDTH_BENCHMARK_ITEM_COUNT)
    expect(first.map((item) => item.id)).toEqual(second.map((item) => item.id))
    expect(itemSetHash(first)).toBe(itemSetHash(second))
    expect(first.filter((item) => item.failVerifyFirstAttempt).map((item) => item.id)).toEqual(["bench-07"])
    expect(first.every((item) => item.worker.length === 6 && item.approve.length === 2)).toBe(true)
  })

  it("changes only when the seed changes", () => {
    expect(itemSetHash(buildSyntheticItemSet(20, 1))).not.toBe(itemSetHash(buildSyntheticItemSet(20, 2)))
  })
})

describe("simulation determinism", () => {
  it("produces byte-identical output for the same item set and width", () => {
    const items = buildSyntheticItemSet(8)
    const first = simulateWidth({ width: 4, items })
    const second = simulateWidth({ width: 4, items })
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
  })

  it("records every phase with p50/p90 and never invents a duration", () => {
    const run = simulateWidth({ width: 4, items: buildSyntheticItemSet(8) })
    for (const phase of ["claimed", "worker", "review", "approve", "merge", "audit"] as const) {
      const stats = run.phases.find((entry) => entry.phase === phase)
      expect(stats).toBeDefined()
      expect(stats?.samples).toBe(8)
      expect(stats?.p50Ms).not.toBeNull()
      expect(stats?.p90Ms).not.toBeNull()
    }
    expect(run.summary.completed).toBe(8)
    expect(run.wallMs).toBeGreaterThan(0)
    expect(run.throughputPerHour).toBeGreaterThan(0)
    expect(run.bottleneck).not.toBeNull()
  })
})

describe("item-metrics contract", () => {
  it("exposes the same {run, summary, items} payload as roadmap metrics --json", () => {
    const result = runWidthBenchmark({ widths: [4, 8] })
    for (const run of result.runs) {
      expect(run.run).toBe(`width-bench-${run.width}`)
      expect(run.items).toHaveLength(WIDTH_BENCHMARK_ITEM_COUNT)
      // The report reads summary.wallMs/throughput/phases, so the summary must
      // be the metrics module's own derivation of the recorded items — not a
      // parallel calculation with a different shape.
      expect(run.summary).toEqual(summarizeRun(run.items))
      expect(run.summary.wallMs).toBe(run.wallMs)
      expect(run.summary.throughputPerHour).toBe(run.throughputPerHour)
      for (const item of run.items) {
        for (const phase of PHASES) expect(item.phases[phase]).toBeDefined()
      }
    }
  })
})

describe("slot accounting", () => {
  it("uses exactly the requested slots at width 8 and never exceeds a governor cap", () => {
    const run = simulateWidth({ width: 8 })
    expect(run.peakInFlight).toBe(8)
    expect(run.load.peakInFlightItems).toBe(8)
    expect(run.provider.peakActive).toBeLessThanOrEqual(6)
    expect(run.heavy.peakActive).toBeLessThanOrEqual(4)
    expect(run.items.every((item) => item.status === "done")).toBe(true)
  })

  it("runs narrower batches at width 4", () => {
    const run = simulateWidth({ width: 4 })
    expect(run.peakInFlight).toBe(4)
    expect(run.provider.peakActive).toBeLessThanOrEqual(4)
    expect(run.heavy.peakActive).toBeLessThanOrEqual(4)
  })

  it("turns extra width above the governor caps into provider/heavy waits, not 429s", () => {
    const narrow = simulateWidth({ width: 8 })
    const wide = simulateWidth({ width: 12 })
    expect(wide.provider.waitMs).toBeGreaterThan(narrow.provider.waitMs)
    expect(wide.heavy.waitMs).toBeGreaterThan(narrow.heavy.waitMs)
    expect(wide.provider.peakActive).toBeLessThanOrEqual(6)
    expect(wide.heavy.peakActive).toBeLessThanOrEqual(4)
    expect(wide.provider.rateLimits).toBe(0)
    const waits = wide.items.flatMap((item) => item.waits)
    expect(waits.some((wait) => wait.kind === "provider")).toBe(true)
    expect(waits.some((wait) => wait.kind === "heavy")).toBe(true)
  })

  it("selects the batch through the real scheduler in roadmap order", () => {
    const items = buildSyntheticItemSet(20)
    const ids = items.map((item) => item.id)
    const summary = summaryFor(ids)
    expect(selectBatch(summary, ids, 8)).toEqual(ids.slice(0, 8))
    expect(selectBatch(summary, ids, 12)).toEqual(ids.slice(0, 12))
    expect(selectBatch(summary, ids, 0)).toEqual([])
  })
})

describe("failure routing", () => {
  it("catches the seeded verify failure and retries it instead of escaping it", () => {
    const run = simulateWidth({ width: 8 })
    expect(run.verification.failures).toBe(1)
    expect(run.verification.retried).toBe(1)
    expect(run.verification.escaped).toBe(0)
    expect(run.retries).toBe(1)
    expect(run.audit.falsePass).toBe(0)
    expect(run.audit.escapedDefects).toBe(0)
    const failed = run.items.find((item) => item.item === "bench-07")
    expect(failed?.status).toBe("done")
    expect(failed?.phases.approve.state).toBe("done")
  })

  it("routes an injected audit failure back to workers and only marks done after the passing audit", () => {
    const run = simulateWidth({ width: 6, items: buildSyntheticItemSet(6), auditFailures: 1 })
    expect(run.audit.attempts).toBe(2)
    expect(run.audit.failed).toBe(1)
    expect(run.audit.passed).toBe(1)
    expect(run.audit.passRate).toBe(0.5)
    expect(run.audit.routedItems).toBe(6)
    expect(run.retries).toBe(6)
    expect(run.audit.falsePass).toBe(0)
    expect(run.audit.escapedDefects).toBe(0)
    expect(run.items.every((item) => item.status === "done")).toBe(true)
    expect(run.items.every((item) => item.attempt >= 1)).toBe(true)
    // The router must not bypass the width: all items return to the pool and
    // only the slots are re-filled.
    expect(run.peakInFlight).toBe(6)
  })
})

describe("comparison and decision", () => {
  it("runs the required 4/6/8 report plus the 10/12 cap measurement", () => {
    const result = runWidthBenchmark({ widths: DEFAULT_BENCHMARK_WIDTHS })
    expect(result.widths).toEqual([4, 6, 8, 10, 12])
    expect(result.rows.map((row) => row.width)).toEqual([4, 6, 8, 10, 12])
    const base = result.rows.find((row) => row.width === 4)
    const wide = result.rows.find((row) => row.width === 8)
    expect(base).toBeDefined()
    expect(wide).toBeDefined()
    expect(wide?.gainVsBase ?? 0).toBeGreaterThan(MIN_USEFUL_GAIN)
    expect(wide?.providerWaitShare ?? 1).toBeLessThanOrEqual(0.1)
    expect(result.recommendation.changed).toBe(true)
    expect(result.recommendation.recommendedWidth).toBe(8)
    expect(result.cap.current).toBe(8)
    expect(result.cap.raiseTo).toBeNull()
    expect(result.itemSetHash).toBe(itemSetHash(buildSyntheticItemSet()))
    // The shipped default is the measured recommendation, not a parallel
    // constant that can drift away from the report.
    expect(DEFAULT_ROADMAP_PARALLEL).toBe(result.recommendation.recommendedWidth)
    expect(ROADMAP_PARALLEL_MAX).toBe(result.maxWidth)
  })

  it("detects a plateau when every later width adds less than the threshold", () => {
    const rows = [
      { width: 4, wallMs: 1000, gainVsPrevious: null },
      { width: 6, wallMs: 700, gainVsPrevious: 0.3 },
      { width: 8, wallMs: 680, gainVsPrevious: 0.028 },
      { width: 10, wallMs: 675, gainVsPrevious: 0.007 },
    ].map((row) => row as WidthRow)
    const saturation = detectSaturation(rows)
    expect(saturation.width).toBe(8)
  })

  it("keeps the base when no width clears the useful-gain bar", () => {
    const rows = [
      { width: 4, wallMs: 1000, gainVsBase: 0, providerWaitShare: 0, auditPassRate: 1, falsePass: 0, escapedDefects: 0 },
      { width: 6, wallMs: 980, gainVsBase: 0.02, providerWaitShare: 0, auditPassRate: 1, falsePass: 0, escapedDefects: 0 },
    ].map((row) => row as WidthRow)
    const recommendation = recommendWidth({ rows, saturation: { width: 6, threshold: 0.05, reason: "test" }, baseWidth: 4, maxWidth: 8 })
    expect(recommendation.changed).toBe(false)
    expect(recommendation.recommendedWidth).toBe(4)
  })

  it("refuses to raise the cap when provider waits explode", () => {
    const rows = [
      { width: 8, wallMs: 1000, gainVsBase: 0.4, providerWaitShare: 0.05, auditPassRate: 1, falsePass: 0, escapedDefects: 0 },
      { width: 12, wallMs: 900, gainVsBase: 0.46, providerWaitShare: 0.27, auditPassRate: 1, falsePass: 0, escapedDefects: 0 },
    ].map((row) => row as WidthRow)
    const decision = decideCap({ rows, maxWidth: 8 })
    expect(decision.raiseTo).toBeNull()
    expect(decision.reason).toContain("keep the cap")
  })
})

describe("CLI", () => {
  it("prints the comparison and the explicit cap statement", () => {
    const session = capture()
    expect(runWidthBenchmarkCli({ widths: "4,8", io: session.io })).toBe(0)
    const text = session.out.join("\n")
    expect(text).toContain("Harness width benchmark")
    expect(text).toContain("recommendation:")
    expect(text).toContain("ROADMAP_PARALLEL_MAX: 8")
    expect(text).toContain("provider rateLimits")
  })

  it("emits machine-readable JSON and a markdown table", () => {
    const json = capture()
    expect(runWidthBenchmarkCli({ widths: "4,8", json: true, io: json.io })).toBe(0)
    const parsed = JSON.parse(json.out.join("\n")) as { version: number; rows: Array<{ width: number }> }
    expect(parsed.version).toBe(1)
    expect(parsed.rows.map((row) => row.width)).toEqual([4, 8])
    const markdown = capture()
    expect(runWidthBenchmarkCli({ widths: "4,8", markdown: true, io: markdown.io })).toBe(0)
    expect(markdown.out.join("\n")).toContain("| width | wall |")
    expect(renderWidthMarkdown(runWidthBenchmark({ widths: [4, 8] }))).toContain("ROADMAP_PARALLEL_MAX")
    expect(renderWidthReport(runWidthBenchmark({ widths: [4, 8] }))).toContain("saturation:")
  })

  it("rejects invalid widths with exit code 2", () => {
    const session = capture()
    expect(runWidthBenchmarkCli({ widths: "4,zero", io: session.io })).toBe(2)
    expect(session.err.join("\n")).toContain("invalid width")
    expect(parseWidthList("8,4,6,4")).toEqual([4, 6, 8])
    expect(() => parseWidthList(",,")).toThrow()
  })
})
