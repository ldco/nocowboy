// Per-item roadmap metrics: durable phase recording, explicit gaps, run
// keying, restart persistence and the summary the width benchmark consumes.
//
// The tests drive the real file store in a throwaway directory, so a restart is
// proven by constructing a second store over the same files, not by keeping the
// first object alive.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  PHASES,
  MetricsError,
  applyPhaseUpdate,
  completeItem,
  createFileItemMetricsStore,
  createFileMetricsSink,
  createMemoryItemMetricsStore,
  createMetricsSink,
  defaultMetricsDir,
  latestRun,
  newItemMetrics,
  percentile,
  recordAuditOutcome,
  redactSensitive,
  renderRunSummary,
  runMetricsCli,
  summarizeRun,
  validateItemMetrics,
  type ItemMetrics,
} from "../../../src/nocowboy/roadmap/metrics"
import { finish } from "../../../src/nocowboy/roadmap/task-worktree"

const roots: string[] = []
const MINUTE = 60_000
const T0 = Date.parse("2026-11-08T10:00:00.000Z")

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-item-metrics-"))
  roots.push(dir)
  return dir
}

function at(minutes: number): number {
  return T0 + minutes * MINUTE
}

function sinkFor(run: string, store = createMemoryItemMetricsStore(), now = () => at(0)) {
  return { store, sink: createMetricsSink({ run, store, now }) }
}

function capture(): { io: { out: (text: string) => void; err: (text: string) => void }; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return { io: { out: (text) => out.push(text), err: (text) => err.push(text) }, out, err }
}

/** Drive one item through every phase; `end` may leave phases pending. */
function recordFullRun(
  sink: ReturnType<typeof createMetricsSink>,
  item: string,
  timings: { claim: number; workerEnd: number; reviewEnd: number; mergeEnd: number; mergeStart?: number; reviewStart?: number },
) {
  sink.record({ item, phase: "claimed", state: "done", at: at(timings.claim) })
  sink.record({ item, phase: "worker", state: "running", at: at(timings.claim) })
  sink.record({ item, phase: "worker", state: "done", at: at(timings.workerEnd) })
  sink.record({ item, phase: "review", state: "running", at: at(timings.reviewStart ?? timings.workerEnd) })
  sink.record({ item, phase: "review", state: "done", at: at(timings.reviewEnd) })
  sink.record({ item, phase: "approve", state: "done", at: at(timings.reviewEnd) })
  sink.record({ item, phase: "merge", state: "running", at: at(timings.mergeStart ?? timings.reviewEnd), incrementAttempt: true })
  sink.record({ item, phase: "merge", state: "done", at: at(timings.mergeEnd) })
}

describe("recording", () => {
  it("records every phase and keeps the explicit not_run gap for audit", () => {
    const { store, sink } = sinkFor("run-a")
    recordFullRun(sink, "alpha", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })
    const [item] = store.loadRun("run-a")
    expect(item).toBeDefined()
    for (const phase of PHASES) expect(item!.phases[phase]).toBeDefined()
    expect(item!.phases.claimed.state).toBe("done")
    expect(item!.phases.worker).toMatchObject({ state: "done" })
    expect(item!.phases.review.state).toBe("done")
    expect(item!.phases.approve.state).toBe("done")
    expect(item!.phases.merge.state).toBe("done")
    // Audit has not run yet — an explicit not_run, never a 0 ms duration.
    expect(item!.phases.audit).toEqual({ state: "not_run", start: null, end: null })
    expect(item!.attempt).toBe(1)
    expect(item!.status).toBe("in_progress")
    expect(item!.tokens).toBeNull()
  })

  it("is idempotent for a completed phase, so a re-attached worktree cannot inflate it", () => {
    const { store, sink } = sinkFor("run-a")
    sink.record({ item: "alpha", phase: "worker", state: "running", at: at(0) })
    sink.record({ item: "alpha", phase: "worker", state: "done", at: at(10) })
    sink.record({ item: "alpha", phase: "worker", state: "done", at: at(50) })
    const [item] = store.loadRun("run-a")
    expect(item!.phases.worker.start).toBe(new Date(at(0)).toISOString())
    expect(item!.phases.worker.end).toBe(new Date(at(10)).toISOString())
  })

  it("records token usage when supplied", () => {
    const { store, sink } = sinkFor("run-a")
    sink.record({ item: "alpha", phase: "worker", state: "running", at: at(0), tokens: { input: 100, output: 20, total: 120 } })
    const [item] = store.loadRun("run-a")
    expect(item!.tokens).toEqual({ input: 100, output: 20, total: 120 })
  })

  it("rejects invalid token usage instead of storing garbage", () => {
    const { sink } = sinkFor("run-a")
    expect(() =>
      sink.record({ item: "alpha", phase: "worker", state: "running", tokens: { input: -1, output: 0, total: 0 } }),
    ).not.toThrow() // the sink swallows write errors by design
    expect(() =>
      applyPhaseUpdate(newItemMetrics("run-a", "alpha"), {
        phase: "worker",
        state: "running",
        tokens: { input: -1, output: 0, total: 0 },
      }),
    ).toThrow(MetricsError)
  })

  it("marks skipped phases explicitly when an item is abandoned", () => {
    const { store, sink } = sinkFor("run-a")
    sink.record({ item: "alpha", phase: "claimed", state: "done", at: at(0) })
    sink.record({ item: "alpha", phase: "worker", state: "running", at: at(0) })
    sink.complete({ item: "alpha", status: "abandoned", blockedReason: "dependency vanished", at: at(5) })
    const [item] = store.loadRun("run-a")
    expect(item!.status).toBe("abandoned")
    expect(item!.blockedReason).toBe("dependency vanished")
    expect(item!.phases.worker.state).toBe("failed")
    for (const phase of ["review", "approve", "merge", "audit"] as const) {
      expect(item!.phases[phase]).toEqual({ state: "skipped", start: null, end: null })
    }
  })

  it("keeps audit pending when an item is only merged", () => {
    const item = completeItem(newItemMetrics("run-a", "alpha"), "merged", null, at(10))
    expect(item.status).toBe("merged")
    expect(item.phases.audit.state).toBe("not_run")
    // Merged is not terminal: phases before it that never ran stay explicit
    // not_run rather than being rewritten as skipped.
    expect(item.phases.review.state).toBe("not_run")
  })
})

describe("instrumented worktree entry points", () => {
  it("records a merge attempt through the real finish wrapper", async () => {
    const { store, sink } = sinkFor("run-finish")
    const root = tempDir()
    const result = await finish({ root, id: "alpha", metrics: sink })
    expect(result.ok).toBe(false)
    const [item] = store.loadRun("run-finish")
    expect(item).toBeDefined()
    expect(item!.item).toBe("alpha")
    expect(item!.attempt).toBe(1)
    expect(item!.phases.merge.state).toBe("failed")
    expect(item!.phases.merge.start).not.toBeNull()
    expect(item!.phases.merge.end).not.toBeNull()
    // The phases before the failed merge are explicit gaps, not zeros.
    expect(item!.phases.claimed.state).toBe("not_run")
    expect(item!.phases.audit.state).toBe("not_run")
  })
})

describe("durability and run keying", () => {
  it("survives a restart: a new store over the same directory reads the records back", () => {
    const root = tempDir()
    const sink = createFileMetricsSink({ root, run: "run-restart", now: () => at(0) })
    recordFullRun(sink, "alpha", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })

    // A "process restart": nothing is retained except the files on disk.
    const reopened = createFileItemMetricsStore(defaultMetricsDir(root))
    const items = reopened.loadRun("run-restart")
    expect(items).toHaveLength(1)
    expect(items[0]!.item).toBe("alpha")
    expect(items[0]!.phases.merge.end).toBe(new Date(at(30)).toISOString())
    expect(reopened.listRuns()).toEqual(["run-restart"])
  })

  it("keeps the same item id in two runs separate", () => {
    const root = tempDir()
    const first = createFileMetricsSink({ root, run: "run-one", now: () => at(0) })
    const second = createFileMetricsSink({ root, run: "run-two", now: () => at(60) })
    recordFullRun(first, "shared-item", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })
    first.complete({ item: "shared-item", status: "merged", at: at(30) })
    second.record({ item: "shared-item", phase: "claimed", state: "done", at: at(60) })
    second.record({ item: "shared-item", phase: "worker", state: "running", at: at(60) })

    const store = createFileItemMetricsStore(defaultMetricsDir(root))
    expect(store.loadRun("run-one")[0]!.status).toBe("merged")
    expect(store.loadRun("run-two")[0]!.status).toBe("in_progress")
    expect(store.loadRun("run-two")[0]!.phases.merge.state).toBe("not_run")
    expect(latestRun(store)).toBe("run-two")
  })

  it("refuses an item file whose embedded run does not match the requested run", () => {
    const dir = tempDir()
    mkdirSync(join(dir, "run-two"), { recursive: true })
    writeFileSync(join(dir, "run-two", "alpha.json"), JSON.stringify(newItemMetrics("run-one", "alpha")), "utf-8")
    const store = createFileItemMetricsStore(dir)
    expect(() => store.loadRun("run-two")).toThrow(MetricsError)
  })

  it("writes one file per item so parallel workers cannot clobber each other", () => {
    const root = tempDir()
    const store = createFileItemMetricsStore(defaultMetricsDir(root))
    const updateItem = store.updateItem
    expect(updateItem).toBeDefined()
    updateItem!("run-parallel", "alpha", (record) => applyPhaseUpdate(record, { phase: "claimed", state: "done" }, at(0)), at(0))
    updateItem!("run-parallel", "beta", (record) => applyPhaseUpdate(record, { phase: "claimed", state: "done" }, at(1)), at(1))
    const items = store.loadRun("run-parallel")
    expect(items.map((item) => item.item)).toEqual(["alpha", "beta"])
    // Filenames are derived, not the raw id, but the records still key by id.
    const files = readdirSync(join(defaultMetricsDir(root), "run-parallel"))
    expect(files).toHaveLength(2)
    expect(files.every((name) => name.endsWith(".json"))).toBe(true)
  })

  it("refuses duplicate item ids in one run", () => {
    const store = createMemoryItemMetricsStore()
    const item = newItemMetrics("run-one", "alpha")
    expect(() => store.saveRun("run-one", [item, item])).toThrow(MetricsError)
  })

  it("rejects unknown fields and malformed phases at the trust boundary", () => {
    const valid = newItemMetrics("run-one", "alpha")
    expect(() => validateItemMetrics({ ...valid, extra: true } as unknown)).toThrow(MetricsError)
    expect(() =>
      validateItemMetrics({
        ...valid,
        phases: { ...valid.phases, worker: { state: "done", start: null, end: null } },
      } as unknown),
    ).toThrow(MetricsError)
  })
})

describe("redaction", () => {
  it("removes secrets, emails and home directories from free-form reasons", () => {
    const cleaned = redactSensitive(
      "failed for alice@example.com under /home/alice with OPENAI_API_KEY=sk-secret123 and Bearer abc.def.ghi token 1234567890abcdef1234567890abcdef",
    )
    expect(cleaned).not.toContain("alice@example.com")
    expect(cleaned).not.toContain("/home/alice")
    expect(cleaned).not.toContain("sk-secret123")
    expect(cleaned).not.toContain("abc.def.ghi")
    expect(cleaned).not.toContain("1234567890abcdef1234567890abcdef")
    expect(cleaned).toContain("[redacted]")
  })

  it("redacts the blocked reason before it reaches the store", () => {
    const { store, sink } = sinkFor("run-a")
    sink.complete({ item: "alpha", status: "blocked", blockedReason: "auth failed: PASSWORD=hunter2 at /home/bob", at: at(0) })
    const [item] = store.loadRun("run-a")
    expect(item!.blockedReason).not.toContain("hunter2")
    expect(item!.blockedReason).not.toContain("/home/bob")
  })
})

describe("summary math", () => {
  it("computes nearest-rank p50/p90", () => {
    expect(percentile([], 50)).toBeNull()
    expect(percentile([40, 10, 30, 20], 50)).toBe(20)
    expect(percentile([40, 10, 30, 20], 90)).toBe(40)
    expect(percentile([10, 20, 30], 50)).toBe(20)
    expect(percentile([10, 20, 30], 0)).toBe(10)
    expect(percentile([10, 20, 30], 100)).toBe(30)
  })

  it("computes throughput, wall time, percentiles and the bottleneck", () => {
    const { store, sink } = sinkFor("run-a")
    // alpha: worker 10m, review 10m, merge 10m, merged
    recordFullRun(sink, "alpha", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })
    sink.complete({ item: "alpha", status: "merged", at: at(30) })
    // beta: worker 15m, review 10m, merge 15m, merged
    recordFullRun(sink, "beta", { claim: 0, workerEnd: 15, reviewEnd: 25, mergeEnd: 40 })
    sink.complete({ item: "beta", status: "merged", at: at(40) })
    // gamma: still in the worker at minute 35
    sink.record({ item: "gamma", phase: "claimed", state: "done", at: at(5) })
    sink.record({ item: "gamma", phase: "worker", state: "running", at: at(5) })
    sink.record({ item: "gamma", phase: "worker", state: "running", at: at(35) })

    const summary = summarizeRun(store.loadRun("run-a"))
    expect(summary.items).toBe(3)
    expect(summary.completed).toBe(2)
    expect(summary.active).toBe(1)
    // Wall: first start at 0, last recorded moment at 40m.
    expect(summary.wallMs).toBe(40 * MINUTE)
    expect(summary.throughputPerHour).toBeCloseTo(3, 10)
    expect(summary.startedAt).toBe(new Date(at(0)).toISOString())
    expect(summary.endedAt).toBe(new Date(at(40)).toISOString())

    const worker = summary.phases.find((entry) => entry.phase === "worker")!
    expect(worker.samples).toBe(2)
    expect(worker.p50Ms).toBe(10 * MINUTE)
    expect(worker.p90Ms).toBe(15 * MINUTE)
    expect(worker.totalMs).toBe(25 * MINUTE)
    expect(worker.running).toBe(1)

    const audit = summary.phases.find((entry) => entry.phase === "audit")!
    expect(audit.samples).toBe(0)
    expect(audit.p50Ms).toBeNull()
    expect(audit.p90Ms).toBeNull()
    expect(audit.totalMs).toBeNull()
    expect(audit.notRun).toBe(3)

    expect(summary.bottleneck?.phase).toBe("worker")
    expect(summary.bottleneck?.p50Ms).toBe(10 * MINUTE)
  })

  it("never reports a missing phase as a zero duration in the rendered table", () => {
    const { sink } = sinkFor("run-a")
    sink.record({ item: "alpha", phase: "claimed", state: "done", at: at(0) })
    const summary = summarizeRun([newItemMetrics("run-a", "alpha")])
    const text = renderRunSummary(summary)
    const reviewLine = text.split("\n").find((line) => line.trimStart().startsWith("review"))!
    expect(reviewLine).toContain("—")
    expect(reviewLine).not.toMatch(/\b0ms\b/)
  })
})

describe("audit outcome", () => {
  it("promotes every merged item to done after a PASS", () => {
    const { store, sink } = sinkFor("run-a")
    recordFullRun(sink, "alpha", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })
    sink.complete({ item: "alpha", status: "merged", at: at(30) })
    recordAuditOutcome({ root: tempDir(), run: "run-a", items: ["alpha"], ok: true, store, at: at(45) })
    const [item] = store.loadRun("run-a")
    expect(item!.status).toBe("done")
    expect(item!.phases.audit.state).toBe("done")
    expect(item!.phases.audit.start).toBe(new Date(at(45)).toISOString())
  })

  it("records the verifier runtime as the audit span when provided", () => {
    const { store, sink } = sinkFor("run-a")
    recordFullRun(sink, "alpha", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })
    sink.complete({ item: "alpha", status: "merged", at: at(30) })
    recordAuditOutcome({ root: tempDir(), run: "run-a", items: ["alpha"], ok: true, store, at: at(45), durationMs: 5 * MINUTE })
    const [item] = store.loadRun("run-a")
    expect(item!.phases.audit.start).toBe(new Date(at(40)).toISOString())
    expect(item!.phases.audit.end).toBe(new Date(at(45)).toISOString())
  })

  it("returns merged items to in_progress with an explicit reason after a FAIL", () => {
    const { store, sink } = sinkFor("run-a")
    recordFullRun(sink, "alpha", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })
    sink.complete({ item: "alpha", status: "merged", at: at(30) })
    recordAuditOutcome({ root: tempDir(), run: "run-a", items: ["alpha"], ok: false, store, at: at(45) })
    const [item] = store.loadRun("run-a")
    expect(item!.status).toBe("in_progress")
    expect(item!.phases.audit.state).toBe("failed")
    expect(item!.blockedReason).toBe("completion-audit failed")
  })
})

describe("CLI", () => {
  it("prints throughput, wall time, p50/p90 and the bottleneck", () => {
    const root = tempDir()
    const sink = createFileMetricsSink({ root, run: "run-cli", now: () => at(0) })
    recordFullRun(sink, "alpha", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })
    sink.complete({ item: "alpha", status: "merged", at: at(30) })

    const { io, out, err } = capture()
    expect(runMetricsCli({ root, io })).toBe(0)
    expect(err).toHaveLength(0)
    const text = out.join("")
    expect(text).toContain("run run-cli")
    expect(text).toContain("throughput:")
    expect(text).toContain("items/hour")
    expect(text).toContain("wall time:")
    expect(text).toContain("p50")
    expect(text).toContain("p90")
    expect(text).toContain("bottleneck:")
  })

  it("emits machine-readable JSON with the summary and items", () => {
    const root = tempDir()
    const sink = createFileMetricsSink({ root, run: "run-json", now: () => at(0) })
    recordFullRun(sink, "alpha", { claim: 0, workerEnd: 10, reviewEnd: 20, mergeEnd: 30 })

    const { io, out } = capture()
    expect(runMetricsCli({ root, run: "run-json", json: true, io })).toBe(0)
    const parsed = JSON.parse(out.join("")) as { run: string; summary: { throughputPerHour: number | null }; items: unknown[] }
    expect(parsed.run).toBe("run-json")
    expect(parsed.summary).toBeDefined()
    expect(parsed.items).toHaveLength(1)
  })

  it("defaults to the newest run and fails cleanly for an unknown one", () => {
    const root = tempDir()
    const older = createFileMetricsSink({ root, run: "run-old", now: () => at(0) })
    older.record({ item: "alpha", phase: "claimed", state: "done", at: at(0) })
    const newer = createFileMetricsSink({ root, run: "run-new", now: () => at(120) })
    newer.record({ item: "beta", phase: "claimed", state: "done", at: at(120) })

    const first = capture()
    expect(runMetricsCli({ root, io: first.io })).toBe(0)
    expect(first.out.join("")).toContain("run run-new")

    const missing = capture()
    expect(runMetricsCli({ root, run: "run-absent", io: missing.io })).toBe(1)
    expect(missing.err.join("")).toContain("unknown roadmap run")
  })
})
