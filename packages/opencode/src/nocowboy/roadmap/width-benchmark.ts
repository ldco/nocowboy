// Deterministic width benchmark for the roadmap conductor.
//
// The default roadmap batch width cannot be raised on belief. This module runs
// one fixed synthetic item set through the real batch selector (`Autopilot.batch`)
// and the real metrics model (`summarizeRun`) at several widths, with a fake
// clock and a discrete-event model of the resource governors:
//
//   - provider: `providerConcurrency` slots (default 6), every model call;
//   - heavy:    `heavyConcurrency` slots (default 4), tests/typecheck/verify;
//   - merge:    one global slot, because merges are serialized;
//   - cpu:      effectively unbounded (attestation bookkeeping).
//
// The item set is built from a fixed seed, so the same command produces the same
// bytes. No timers, no randomness at run time, no wall-clock reads: a report is
// reproducible on any machine. The output is a comparison of wall time,
// throughput, per-phase p50/p90, provider/heavy/merge waits, a load proxy,
// audit pass rate, retries and routed failures.
//
// Widths above `ROADMAP_PARALLEL_MAX` are accepted here on purpose: the ticket
// requires measuring 10–12 to decide whether the cap itself should move. The
// production selector still clamps to the cap; the simulation repeats the
// scheduler window to model a raised cap.

import { createHash } from "node:crypto"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { ROADMAP_PARALLEL_MAX } from "@/nocowboy/session/goal"
import { resolveGovernorLimits, type GovernorLimits } from "@/nocowboy/governor/limits"
import {
  appendWait,
  applyPhaseUpdate,
  completeItem,
  formatDuration,
  newItemMetrics,
  summarizeRun,
  type ItemMetrics,
  type Phase,
  type PhaseStats,
  type RunSummary,
} from "./metrics"

const WIDTH_BENCHMARK_VERSION = 1
const WIDTH_BENCHMARK_SEED = 0x5eed1e55
/** Fixed epoch: every report has the same timestamps, independent of the machine. */
const WIDTH_BENCHMARK_EPOCH = Date.parse("2026-11-08T10:00:00.000Z")
export const WIDTH_BENCHMARK_ITEM_COUNT = 20
/** The widths the ticket requires: the current default, a midpoint, and the cap. */
const PRIMARY_BENCHMARK_WIDTHS: readonly number[] = [4, 6, 8]
/** Measured only to decide whether the cap is saturated. */
const EXTENDED_BENCHMARK_WIDTHS: readonly number[] = [10, 12]
export const DEFAULT_BENCHMARK_WIDTHS: readonly number[] = [...PRIMARY_BENCHMARK_WIDTHS, ...EXTENDED_BENCHMARK_WIDTHS]
/** A width is only worth changing to when it cuts wall time by at least this much. */
export const MIN_USEFUL_GAIN = 0.1
/** Marginal gain below this means the width has saturated. */
const SATURATION_GAIN = 0.05
/** Provider queue wait above this share of provider busy time is thrash, not speedup. */
const MAX_PROVIDER_WAIT_SHARE = 0.1

// Deterministic token model. Tokens are not the width differentiator (the same
// work is done at every width), but retries do change them, so the report shows
// a modeled count instead of silently omitting cost.
const MODEL_INPUT_TOKENS_PER_CALL = 6_000
const MODEL_OUTPUT_TOKENS_PER_SECOND = 45

const AUDIT_BASE_MS = 120_000
const AUDIT_PER_ITEM_MS = 2_000

type BenchmarkResource = "provider" | "heavy" | "cpu" | "merge"

interface SyntheticTask {
  resource: BenchmarkResource
  label: string
  ms: number
}

interface SyntheticItem {
  id: string
  /** Ordered work of the worker phase (model calls and heavy commands). */
  worker: SyntheticTask[]
  /** The reviewer's model call. */
  review: SyntheticTask
  /** Approve-phase work: the item verify (heavy) plus attestation (cpu). */
  approve: SyntheticTask[]
  mergeMs: number
  /**
   * The item's verify fails on its first attempt and is routed back to the
   * worker. One deterministic failure in the set proves the router is exercised
   * at every width without inflating the escaped-defect count.
   */
  failVerifyFirstAttempt: boolean
}

interface PlannedTask extends SyntheticTask {
  phase: Phase
}

interface RuntimeItem {
  spec: SyntheticItem
  index: number
  record: ItemMetrics
  started: boolean
  merged: boolean
  done: boolean
  pointer: number
  plan: PlannedTask[]
  phase: Phase
  verifyFailed: boolean
  verifyPassed: boolean
  retryCount: number
  tokens: { input: number; output: number }
}

interface QueuedTask {
  runtime: RuntimeItem
  task: PlannedTask
  eligibleAt: number
}

interface RunningTask {
  runtime: RuntimeItem | null
  task: PlannedTask
  resource: BenchmarkResource
  endAt: number
  audit: boolean
}

interface ResourceState {
  limit: number
  active: number
  queue: QueuedTask[]
  waitMs: number
  waitedCalls: number
  heldMs: number
  peakActive: number
  peakDemand: number
}

interface ProviderWidthStats {
  /** Model calls started. */
  calls: number
  /** Time model calls spent queued for a provider slot. */
  waitMs: number
  waitedCalls: number
  /** Highest number of simultaneous model calls (never above the governor cap). */
  peakActive: number
  /** Highest number of calls active + queued (the pressure width adds). */
  peakDemand: number
  /** External 429s observed. Zero by design while the governor holds the cap. */
  rateLimits: number
  /** Total time model calls held a slot. */
  busyMs: number
  /** waitMs / busyMs; the thrash signal. */
  waitShare: number
  /** Modeled tokens, not measured provider usage. */
  modeledTokens: number
}

interface HeavyWidthStats {
  limit: number
  waitMs: number
  waitedCalls: number
  heldMs: number
  peakActive: number
  peakDemand: number
}

interface MergeWidthStats {
  /** Merge-lock wait (serialized merges); not one of the metrics wait kinds. */
  waitMs: number
  heldMs: number
  peakQueue: number
}

interface LoadWidthStats {
  /** Time-weighted concurrency proxy: heavy 1, merge 0.5, cpu 0.5, provider 0.15. */
  mean: number
  peak: number
  meanInFlightItems: number
  peakInFlightItems: number
}

interface AuditWidthStats {
  attempts: number
  passed: number
  failed: number
  /** passed / attempts; null when no audit ran. */
  passRate: number | null
  /** Items returned to the worker by a failing audit. */
  routedItems: number
  /** Items marked done while their audit did not pass. */
  falsePass: number
  /** Items marked done while their own verify never passed. */
  escapedDefects: number
}

interface VerificationWidthStats {
  verifications: number
  failures: number
  retried: number
  /** Items merged without a passing verify. */
  escaped: number
}

interface WidthRun {
  width: number
  run: string
  items: ItemMetrics[]
  summary: RunSummary
  wallMs: number
  throughputPerHour: number | null
  phases: PhaseStats[]
  bottleneck: RunSummary["bottleneck"]
  provider: ProviderWidthStats
  heavy: HeavyWidthStats
  merge: MergeWidthStats
  load: LoadWidthStats
  audit: AuditWidthStats
  verification: VerificationWidthStats
  retries: number
  peakInFlight: number
  modeledTokens: number
  itemSetHash: string
}

interface WidthSimulationInput {
  width: number
  items?: readonly SyntheticItem[]
  limits?: Partial<GovernorLimits>
  /** Failing audits to inject before the final PASS (default 0). */
  auditFailures?: number
  epoch?: number
  runId?: string
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

function seconds(random: () => number, min: number, max: number): number {
  return Math.round(min + random() * (max - min)) * 1_000
}

/**
 * The stable 20-item set. Durations are seeded, not wall-clock measurements:
 * the shape (two heavy commands, four model calls, a review, a verify, a merge)
 * mirrors a roadmap item; only the exact lengths vary. Same seed → same set.
 */
export function buildSyntheticItemSet(
  count: number = WIDTH_BENCHMARK_ITEM_COUNT,
  seed: number = WIDTH_BENCHMARK_SEED,
): SyntheticItem[] {
  const total = Math.max(0, Math.floor(count))
  const random = mulberry32(seed)
  const items: SyntheticItem[] = []
  for (let index = 0; index < total; index += 1) {
    items.push({
      id: `bench-${String(index + 1).padStart(2, "0")}`,
      worker: [
        { resource: "provider", label: "model:plan", ms: seconds(random, 25, 40) },
        { resource: "provider", label: "model:implement", ms: seconds(random, 60, 100) },
        { resource: "heavy", label: "bun test", ms: seconds(random, 50, 80) },
        { resource: "provider", label: "model:repair", ms: seconds(random, 20, 35) },
        { resource: "heavy", label: "bun run typecheck", ms: seconds(random, 25, 45) },
        { resource: "provider", label: "model:handoff", ms: seconds(random, 10, 20) },
      ],
      review: { resource: "provider", label: "model:review", ms: seconds(random, 30, 50) },
      approve: [
        { resource: "heavy", label: "verify", ms: seconds(random, 30, 50) },
        { resource: "cpu", label: "attest", ms: seconds(random, 5, 10) },
      ],
      mergeMs: seconds(random, 10, 20),
      // The 7th item hits a verification failure once; every width must catch
      // and route it, so a width that escapes it is visible as escapedDefects.
      failVerifyFirstAttempt: index === 6,
    })
  }
  return items
}

/** Stable fingerprint of the item set, so two reports are provably the same input. */
export function itemSetHash(items: readonly SyntheticItem[]): string {
  const canonical = items.map((item) => ({
    id: item.id,
    worker: item.worker.map((task) => [task.resource, task.label, task.ms]),
    review: [item.review.resource, item.review.label, item.review.ms],
    approve: item.approve.map((task) => [task.resource, task.label, task.ms]),
    mergeMs: item.mergeMs,
    failVerifyFirstAttempt: item.failVerifyFirstAttempt,
  }))
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16)
}

function planFor(spec: SyntheticItem): PlannedTask[] {
  return [
    ...spec.worker.map((task) => ({ ...task, phase: "worker" as const })),
    { ...spec.review, phase: "review" as const },
    ...spec.approve.map((task) => ({ ...task, phase: "approve" as const })),
    { resource: "merge" as const, label: "merge", ms: spec.mergeMs, phase: "merge" as const },
  ]
}

function estimateTokens(ms: number): { input: number; output: number } {
  return {
    input: MODEL_INPUT_TOKENS_PER_CALL,
    output: Math.round((ms / 1_000) * MODEL_OUTPUT_TOKENS_PER_SECOND),
  }
}

function auditDuration(items: number): number {
  return AUDIT_BASE_MS + Math.max(0, items) * AUDIT_PER_ITEM_MS
}

function baseSummary(ids: readonly string[]): Autopilot.RoadmapSummary {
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

/**
 * Select up to `capacity` ids through the real batch selector. The production
 * selector hard-caps one window at ROADMAP_PARALLEL_MAX, so a hypothetical
 * width above the cap repeats the window instead of bypassing the scheduler.
 */
export function selectBatch(
  base: Autopilot.RoadmapSummary,
  ready: readonly string[],
  capacity: number,
): string[] {
  const remaining = [...ready]
  const picked: string[] = []
  let left = Math.max(0, Math.floor(capacity))
  while (left > 0 && remaining.length > 0) {
    const window = Autopilot.batch({ ...base, ready: [...remaining], actionable: [...remaining] }, left)
    if (window.length === 0) break
    let grew = false
    for (const id of window) {
      if (picked.includes(id)) continue
      picked.push(id)
      grew = true
    }
    if (!grew) break
    for (const id of picked) {
      const index = remaining.indexOf(id)
      if (index >= 0) remaining.splice(index, 1)
    }
    left = capacity - picked.length
  }
  return picked
}

function emptyResource(limit: number): ResourceState {
  return {
    limit: Math.max(1, Math.floor(limit)),
    active: 0,
    queue: [],
    waitMs: 0,
    waitedCalls: 0,
    heldMs: 0,
    peakActive: 0,
    peakDemand: 0,
  }
}

/**
 * Run one width over one item set with a fake clock. Deterministic: all
 * randomness lives in the item set, all timestamps derive from the fixed epoch.
 */
export function simulateWidth(input: WidthSimulationInput): WidthRun {
  const width = Math.max(1, Math.floor(input.width))
  const specs = input.items ?? buildSyntheticItemSet()
  if (specs.length === 0) throw new Error("width benchmark requires at least one item")
  const limits = { ...resolveGovernorLimits({}, {}), ...(input.limits ?? {}) }
  const epoch = input.epoch ?? WIDTH_BENCHMARK_EPOCH
  const run = input.runId ?? `width-bench-${width}`
  const hash = itemSetHash(specs)
  let auditFailuresRemaining = Math.max(0, Math.floor(input.auditFailures ?? 0))

  const resources: Record<BenchmarkResource, ResourceState> = {
    provider: emptyResource(limits.providerConcurrency),
    heavy: emptyResource(limits.heavyConcurrency),
    merge: emptyResource(1),
    // CPU work is effectively unbounded; the fake limit is only a placeholder.
    cpu: emptyResource(Number.MAX_SAFE_INTEGER),
  }

  const runtimes: RuntimeItem[] = specs.map((spec, index) => ({
    spec,
    index,
    record: newItemMetrics(run, spec.id, epoch),
    started: false,
    merged: false,
    done: false,
    pointer: 0,
    plan: planFor(spec),
    phase: "worker",
    verifyFailed: false,
    verifyPassed: false,
    retryCount: 0,
    tokens: { input: 0, output: 0 },
  }))
  const byId = new Map(runtimes.map((runtime) => [runtime.spec.id, runtime]))
  const base = baseSummary(runtimes.map((runtime) => runtime.spec.id))
  const ready = runtimes.map((runtime) => runtime.spec.id)

  let running: RunningTask[] = []
  let now = 0
  let lastSampleAt = 0
  let loadWeightedMs = 0
  let inFlightWeightedMs = 0
  let peakLoad = 0
  let peakInFlight = 0
  let providerCalls = 0
  const providerRateLimits = 0
  let verificationFailures = 0
  let verificationRuns = 0
  let retries = 0
  let auditStarted = false
  let auditDone = false
  const audit = { attempts: 0, passed: 0, failed: 0, routedItems: 0 }

  const inFlight = (): number => runtimes.filter((runtime) => runtime.started && !runtime.merged && !runtime.done).length
  const currentLoad = (): number =>
    resources.heavy.active * 1 + resources.merge.active * 0.5 + resources.cpu.active * 0.5 + resources.provider.active * 0.15

  const sample = (at: number): void => {
    const delta = at - lastSampleAt
    if (delta > 0) {
      loadWeightedMs += delta * currentLoad()
      inFlightWeightedMs += delta * inFlight()
      lastSampleAt = at
    }
    const load = currentLoad()
    if (load > peakLoad) peakLoad = load
    const items = inFlight()
    if (items > peakInFlight) peakInFlight = items
  }

  const recordPhase = (runtime: RuntimeItem, phase: Phase, state: "running" | "done" | "failed", at: number): void => {
    runtime.record = applyPhaseUpdate(runtime.record, { phase, state, at })
  }

  const startAudit = (at: number): void => {
    auditStarted = true
    for (const runtime of runtimes) recordPhase(runtime, "audit", "running", at)
    running.push({
      runtime: null,
      task: { resource: "heavy", label: "audit:verify-roadmap", ms: auditDuration(runtimes.length), phase: "audit" },
      resource: "heavy",
      endAt: at + auditDuration(runtimes.length),
      audit: true,
    })
    resources.heavy.active += 1
    resources.heavy.heldMs += auditDuration(runtimes.length)
    resources.heavy.peakActive = Math.max(resources.heavy.peakActive, resources.heavy.active)
  }

  const enqueue = (runtime: RuntimeItem, task: PlannedTask, at: number): void => {
    if (task.resource === "cpu") {
      resources.cpu.active += 1
      resources.cpu.heldMs += task.ms
      resources.cpu.peakActive = Math.max(resources.cpu.peakActive, resources.cpu.active)
      running.push({ runtime, task, resource: "cpu", endAt: at + task.ms, audit: false })
      return
    }
    const resource = resources[task.resource]
    resource.queue.push({ runtime, task, eligibleAt: at })
    resource.peakDemand = Math.max(resource.peakDemand, resource.active + resource.queue.length)
    if (task.resource === "merge") resource.peakDemand = Math.max(resource.peakDemand, resource.queue.length)
  }

  const startQueued = (resourceName: Exclude<BenchmarkResource, "cpu">, entry: QueuedTask, at: number): void => {
    const resource = resources[resourceName]
    const waitMs = Math.max(0, at - entry.eligibleAt)
    resource.active += 1
    resource.waitMs += waitMs
    resource.heldMs += entry.task.ms
    if (waitMs > 0) {
      resource.waitedCalls += 1
      if (resourceName === "provider") {
        entry.runtime.record = appendWait(entry.runtime.record, {
          kind: "provider",
          label: entry.task.label,
          ms: waitMs,
          at,
        })
      } else if (resourceName === "heavy") {
        entry.runtime.record = appendWait(entry.runtime.record, {
          kind: "heavy",
          label: entry.task.label,
          ms: waitMs,
          at,
        })
      }
    }
    resource.peakActive = Math.max(resource.peakActive, resource.active)
    if (resourceName === "provider") providerCalls += 1
    if (entry.task.label === "verify") verificationRuns += 1
    running.push({ runtime: entry.runtime, task: entry.task, resource: resourceName, endAt: at + entry.task.ms, audit: false })
  }

  const pump = (at: number): void => {
    for (const name of ["provider", "heavy", "merge"] as const) {
      const resource = resources[name]
      while (resource.active < resource.limit && resource.queue.length > 0) {
        const entry = resource.queue.shift()
        if (!entry) break
        startQueued(name, entry, at)
      }
    }
  }

  const startItem = (runtime: RuntimeItem, at: number): void => {
    runtime.started = true
    runtime.merged = false
    runtime.done = false
    runtime.pointer = 0
    runtime.plan = planFor(runtime.spec)
    runtime.phase = "worker"
    // Verify state survives an audit-driven rerun: an item that already passed
    // its verify must not be allowed to hit the seeded first-attempt failure a
    // second time.
    runtime.record = applyPhaseUpdate(runtime.record, { phase: "claimed", state: "done", at, status: "in_progress" })
    runtime.record = applyPhaseUpdate(runtime.record, { phase: "worker", state: "running", at })
    const first = runtime.plan[0]
    if (!first) throw new Error(`item "${runtime.spec.id}" has an empty plan`)
    enqueue(runtime, first, at)
    sample(at)
  }

  const dispatch = (at: number): void => {
    const capacity = width - inFlight()
    if (capacity <= 0 || ready.length === 0) return
    const picked = selectBatch(base, ready, capacity)
    for (const id of picked) {
      const runtime = byId.get(id)
      if (!runtime || runtime.started) continue
      const index = ready.indexOf(id)
      if (index >= 0) ready.splice(index, 1)
      startItem(runtime, at)
    }
  }

  const completeAudit = (at: number): void => {
    audit.attempts += 1
    const fails = auditFailuresRemaining > 0
    if (fails) {
      audit.failed += 1
      auditFailuresRemaining -= 1
      audit.routedItems += runtimes.length
      // A failing audit returns every merged item to the pool; the slot pool
      // decides how many start again. Starting all 20 at once would bypass the
      // width being measured.
      for (const runtime of runtimes) {
        recordPhase(runtime, "audit", "failed", at)
        runtime.merged = false
        runtime.done = false
        runtime.started = false
        runtime.pointer = 0
        runtime.plan = planFor(runtime.spec)
        runtime.phase = "worker"
        runtime.record = { ...runtime.record, status: "in_progress", updatedAt: new Date(at).toISOString() }
        retries += 1
        if (!ready.includes(runtime.spec.id)) ready.push(runtime.spec.id)
      }
      auditStarted = false
      return
    }
    audit.passed += 1
    for (const runtime of runtimes) {
      recordPhase(runtime, "audit", "done", at)
      if (runtime.tokens.input + runtime.tokens.output > 0) {
        const total = runtime.tokens.input + runtime.tokens.output
        runtime.record = applyPhaseUpdate(runtime.record, {
          phase: "audit",
          state: "done",
          at,
          tokens: { input: runtime.tokens.input, output: runtime.tokens.output, total },
        })
      }
      runtime.record = completeItem(runtime.record, "done", null, at)
      runtime.done = true
    }
    auditDone = true
  }

  const advance = (runtime: RuntimeItem, at: number): void => {
    const finished = runtime.plan[runtime.pointer]
    if (!finished) throw new Error(`item "${runtime.spec.id}" has no current task`)
    const next = runtime.plan[runtime.pointer + 1]
    if (!next || next.phase !== finished.phase) recordPhase(runtime, finished.phase, "done", at)
    if (!next) {
      runtime.merged = true
      runtime.record = completeItem(runtime.record, "merged", null, at)
      return
    }
    runtime.pointer += 1
    if (next.phase !== finished.phase) {
      runtime.phase = next.phase
      runtime.record = applyPhaseUpdate(runtime.record, { phase: next.phase, state: "running", at })
      if (next.phase === "merge") {
        runtime.record = applyPhaseUpdate(runtime.record, { phase: "merge", state: "running", at, incrementAttempt: true })
      }
    }
    enqueue(runtime, next, at)
  }

  const completeTask = (task: RunningTask, at: number): void => {
    const runtime = task.runtime
    if (!runtime) return
    if (task.resource === "cpu") {
      resources.cpu.active = Math.max(0, resources.cpu.active - 1)
    } else {
      resources[task.resource].active = Math.max(0, resources[task.resource].active - 1)
    }
    if (task.resource === "provider") {
      const tokens = estimateTokens(task.task.ms)
      runtime.tokens.input += tokens.input
      runtime.tokens.output += tokens.output
    }
    if (
      task.task.label === "verify" &&
      runtime.spec.failVerifyFirstAttempt &&
      !runtime.verifyFailed &&
      !runtime.verifyPassed
    ) {
      runtime.verifyFailed = true
      runtime.retryCount += 1
      verificationFailures += 1
      retries += 1
      recordPhase(runtime, "approve", "failed", at)
      runtime.record = applyPhaseUpdate(runtime.record, { phase: "worker", state: "running", at, status: "in_progress" })
      runtime.merged = false
      runtime.pointer = 0
      runtime.plan = planFor(runtime.spec)
      runtime.phase = "worker"
      const first = runtime.plan[0]
      if (!first) throw new Error(`item "${runtime.spec.id}" has an empty plan`)
      enqueue(runtime, first, at)
      return
    }
    if (task.task.label === "verify") runtime.verifyPassed = true
    advance(runtime, at)
  }

  let iterations = 0
  dispatch(now)
  pump(now)
  sample(now)
  for (;;) {
    iterations += 1
    if (iterations > 2_000_000) throw new Error("width benchmark simulation did not converge")
    if (!auditStarted && ready.length === 0 && runtimes.every((runtime) => runtime.merged)) {
      startAudit(now)
      pump(now)
    }
    if (auditDone) break
    if (running.length === 0) throw new Error("width benchmark simulation deadlocked with work remaining")
    let next = Number.POSITIVE_INFINITY
    for (const task of running) if (task.endAt < next) next = task.endAt
    sample(next)
    now = next
    const completed = running.filter((task) => task.endAt === now)
    running = running.filter((task) => task.endAt !== now)
    completed.sort((a, b) => {
      const ai = a.runtime?.index ?? Number.MAX_SAFE_INTEGER
      const bi = b.runtime?.index ?? Number.MAX_SAFE_INTEGER
      if (ai !== bi) return ai - bi
      return a.task.label < b.task.label ? -1 : a.task.label > b.task.label ? 1 : 0
    })
    for (const task of completed) {
      if (task.audit) {
        resources.heavy.active = Math.max(0, resources.heavy.active - 1)
        completeAudit(now)
        continue
      }
      completeTask(task, now)
    }
    dispatch(now)
    pump(now)
    sample(now)
  }

  sample(now)
  const items = runtimes.map((runtime) => runtime.record).sort((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0))
  const summary = summarizeRun(items)
  const wallMs = summary.wallMs ?? 0
  const provider = resources.provider
  const heavy = resources.heavy
  const merge = resources.merge
  const modeledTokens = runtimes.reduce((sum, runtime) => sum + runtime.tokens.input + runtime.tokens.output, 0)
  const doneItems = runtimes.filter((runtime) => runtime.done)
  const falsePass = doneItems.filter((runtime) => !runtime.verifyPassed && !runtime.verifyFailed).length
  const escapedDefects = doneItems.filter((runtime) => runtime.verifyFailed && !runtime.verifyPassed).length
  const escaped = runtimes.filter((runtime) => runtime.merged && !runtime.verifyPassed).length

  return {
    width,
    run,
    items,
    summary,
    wallMs,
    throughputPerHour: summary.throughputPerHour,
    phases: summary.phases,
    bottleneck: summary.bottleneck,
    provider: {
      calls: providerCalls,
      waitMs: provider.waitMs,
      waitedCalls: provider.waitedCalls,
      peakActive: provider.peakActive,
      peakDemand: provider.peakDemand,
      rateLimits: providerRateLimits,
      busyMs: provider.heldMs,
      waitShare: provider.heldMs > 0 ? provider.waitMs / provider.heldMs : 0,
      modeledTokens,
    },
    heavy: {
      limit: heavy.limit,
      waitMs: heavy.waitMs,
      waitedCalls: heavy.waitedCalls,
      heldMs: heavy.heldMs,
      peakActive: heavy.peakActive,
      peakDemand: heavy.peakDemand,
    },
    merge: { waitMs: merge.waitMs, heldMs: merge.heldMs, peakQueue: merge.peakDemand },
    load: {
      mean: wallMs > 0 ? loadWeightedMs / wallMs : 0,
      peak: peakLoad,
      meanInFlightItems: wallMs > 0 ? inFlightWeightedMs / wallMs : 0,
      peakInFlightItems: peakInFlight,
    },
    audit: {
      attempts: audit.attempts,
      passed: audit.passed,
      failed: audit.failed,
      passRate: audit.attempts > 0 ? audit.passed / audit.attempts : null,
      routedItems: audit.routedItems,
      falsePass,
      escapedDefects,
    },
    verification: {
      verifications: verificationRuns,
      failures: verificationFailures,
      retried: verificationFailures,
      escaped,
    },
    retries,
    peakInFlight,
    modeledTokens,
    itemSetHash: hash,
  }
}

// ── Comparison and recommendation ──────────────────────────────────────────

export interface WidthRow {
  width: number
  primary: boolean
  wallMs: number
  throughputPerHour: number | null
  speedupVsBase: number
  gainVsBase: number
  gainVsPrevious: number | null
  providerWaitShare: number
  providerWaitMs: number
  providerRateLimits: number
  heavyWaitMs: number
  mergeWaitMs: number
  loadMean: number
  loadPeak: number
  peakInFlight: number
  auditPassRate: number | null
  falsePass: number
  escapedDefects: number
  verificationFailures: number
  retries: number
  bottleneck: string | null
  workerP50Ms: number | null
  workerP90Ms: number | null
  reviewP50Ms: number | null
  reviewP90Ms: number | null
  mergeP50Ms: number | null
  mergeP90Ms: number | null
  auditP50Ms: number | null
  modeledTokens: number
}

interface WidthRecommendation {
  baseWidth: number
  recommendedWidth: number
  changed: boolean
  reason: string
}

interface CapDecision {
  current: number
  raiseTo: number | null
  reason: string
}

interface SaturationFinding {
  width: number | null
  threshold: number
  reason: string
}

interface WidthBenchmarkResult {
  version: number
  itemCount: number
  itemSetHash: string
  seed: number
  epoch: number
  limits: Pick<
    GovernorLimits,
    "heavyConcurrency" | "providerConcurrency" | "providerPerHour" | "providerMaxRetries" | "providerBaseBackoffMs" | "providerMaxBackoffMs"
  >
  baseWidth: number
  maxWidth: number
  widths: number[]
  runs: WidthRun[]
  rows: WidthRow[]
  saturation: SaturationFinding
  recommendation: WidthRecommendation
  cap: CapDecision
}

interface WidthBenchmarkInput {
  /** Historical baseline; the width the default is measured against. */
  baseWidth?: number
  /** Production cap used for the recommendation; extended widths may exceed it. */
  maxWidth?: number
  widths?: readonly number[]
  items?: readonly SyntheticItem[]
  limits?: Partial<GovernorLimits>
  auditFailures?: number
  epoch?: number
}

function normalizedWidths(input: readonly number[] | undefined): number[] {
  const values = input && input.length > 0 ? input : DEFAULT_BENCHMARK_WIDTHS
  const unique = new Set<number>()
  for (const value of values) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`invalid benchmark width: ${String(value)}`)
    unique.add(value)
  }
  const sorted = [...unique].sort((a, b) => a - b)
  if (sorted.length === 0) throw new Error("benchmark requires at least one width")
  return sorted
}

function phaseStat(run: WidthRun, phase: Phase): PhaseStats | undefined {
  return run.phases.find((entry) => entry.phase === phase)
}

function rowFor(run: WidthRun, baseWall: number, previousWall: number | null): WidthRow {
  const worker = phaseStat(run, "worker")
  const review = phaseStat(run, "review")
  const merge = phaseStat(run, "merge")
  const audit = phaseStat(run, "audit")
  return {
    width: run.width,
    primary: PRIMARY_BENCHMARK_WIDTHS.includes(run.width),
    wallMs: run.wallMs,
    throughputPerHour: run.throughputPerHour,
    speedupVsBase: run.wallMs > 0 ? baseWall / run.wallMs : 1,
    gainVsBase: baseWall > 0 ? (baseWall - run.wallMs) / baseWall : 0,
    gainVsPrevious: previousWall !== null && previousWall > 0 ? (previousWall - run.wallMs) / previousWall : null,
    providerWaitShare: run.provider.waitShare,
    providerWaitMs: run.provider.waitMs,
    providerRateLimits: run.provider.rateLimits,
    heavyWaitMs: run.heavy.waitMs,
    mergeWaitMs: run.merge.waitMs,
    loadMean: run.load.mean,
    loadPeak: run.load.peak,
    peakInFlight: run.peakInFlight,
    auditPassRate: run.audit.passRate,
    falsePass: run.audit.falsePass,
    escapedDefects: run.audit.escapedDefects,
    verificationFailures: run.verification.failures,
    retries: run.retries,
    bottleneck: run.bottleneck ? `${run.bottleneck.phase} (${Math.round(run.bottleneck.p50Ms)}ms)` : null,
    workerP50Ms: worker?.p50Ms ?? null,
    workerP90Ms: worker?.p90Ms ?? null,
    reviewP50Ms: review?.p50Ms ?? null,
    reviewP90Ms: review?.p90Ms ?? null,
    mergeP50Ms: merge?.p50Ms ?? null,
    mergeP90Ms: merge?.p90Ms ?? null,
    auditP50Ms: audit?.p50Ms ?? null,
    modeledTokens: run.modeledTokens,
  }
}

/**
 * A width has saturated when every measured width from it onward adds less than
 * SATURATION_GAIN over its predecessor. That catches a plateau instead of
 * mistaking noise for headroom.
 */
export function detectSaturation(rows: readonly WidthRow[], threshold = SATURATION_GAIN): SaturationFinding {
  const ordered = [...rows].sort((a, b) => a.width - b.width)
  for (let index = 1; index < ordered.length; index += 1) {
    let plateau = true
    for (let later = index; later < ordered.length; later += 1) {
      const gain = ordered[later].gainVsPrevious
      if (gain === null || gain >= threshold) {
        plateau = false
        break
      }
    }
    if (plateau) {
      return {
        width: ordered[index].width,
        threshold,
        reason: `every measured width from ${ordered[index].width} onward adds less than ${Math.round(threshold * 100)}% over its predecessor`,
      }
    }
  }
  return {
    width: null,
    threshold,
    reason: `no plateau found through width ${ordered[ordered.length - 1]?.width ?? 0}; the governor limits still leave headroom`,
  }
}

/**
 * Pick the default width from data. `baseWidth` is the width the current default
 * uses; a change is only recommended when the candidate is at least
 * MIN_USEFUL_GAIN faster and does not increase provider thrash or defects.
 */
export function recommendWidth(input: {
  rows: readonly WidthRow[]
  saturation: SaturationFinding
  baseWidth: number
  maxWidth: number
}): WidthRecommendation {
  const ordered = [...input.rows].sort((a, b) => a.width - b.width)
  const base = ordered.find((row) => row.width === input.baseWidth)
  if (!base) {
    return {
      baseWidth: input.baseWidth,
      recommendedWidth: input.baseWidth,
      changed: false,
      reason: `baseline width ${input.baseWidth} was not measured; no default change`,
    }
  }
  const ceiling = Math.min(input.saturation.width ?? input.maxWidth, input.maxWidth)
  const candidates = ordered.filter(
    (row) =>
      row.width <= ceiling &&
      row.width > 0 &&
      row.gainVsBase >= MIN_USEFUL_GAIN &&
      row.providerWaitShare <= MAX_PROVIDER_WAIT_SHARE &&
      row.auditPassRate !== null &&
      row.auditPassRate >= 1 &&
      row.falsePass === 0 &&
      row.escapedDefects === 0,
  )
  if (candidates.length === 0) {
    const rejectedAsk = ordered.filter((row) => row.width <= input.maxWidth && row.gainVsBase >= MIN_USEFUL_GAIN)
    const reason =
      rejectedAsk.length === 0
        ? `no width up to the cap ${input.maxWidth} cuts wall time by ${Math.round(MIN_USEFUL_GAIN * 100)}% or more`
        : `width(s) ${rejectedAsk.map((row) => row.width).join(", ")} gained enough wall time but failed a guard (provider wait share > ${Math.round(MAX_PROVIDER_WAIT_SHARE * 100)}% or a defect-routing check)`
    return { baseWidth: input.baseWidth, recommendedWidth: input.baseWidth, changed: false, reason }
  }
  const best = [...candidates].sort((a, b) => a.wallMs - b.wallMs || a.width - b.width)[0]
  if (!best) {
    return { baseWidth: input.baseWidth, recommendedWidth: input.baseWidth, changed: false, reason: "no eligible width" }
  }
  if (best.width === input.baseWidth) {
    return {
      baseWidth: input.baseWidth,
      recommendedWidth: input.baseWidth,
      changed: false,
      reason: `width ${input.baseWidth} is already the best measured width within the cap and guards`,
    }
  }
  return {
    baseWidth: input.baseWidth,
    recommendedWidth: best.width,
    changed: true,
    reason: `width ${best.width} cuts wall time ${(best.gainVsBase * 100).toFixed(1)}% versus width ${input.baseWidth} with provider wait share ${(best.providerWaitShare * 100).toFixed(1)}% and zero false-PASS/escaped defects`,
  }
}

/** Decide whether the hard cap itself should move, using the extended widths. */
export function decideCap(input: { rows: readonly WidthRow[]; maxWidth: number }): CapDecision {
  const ordered = [...input.rows].sort((a, b) => a.width - b.width)
  const atCap = ordered.find((row) => row.width === input.maxWidth)
  const beyond = ordered.filter((row) => row.width > input.maxWidth)
  if (!atCap) {
    return {
      current: input.maxWidth,
      raiseTo: null,
      reason: `the cap width ${input.maxWidth} was not measured; no evidence to move it`,
    }
  }
  if (beyond.length === 0) {
    return { current: input.maxWidth, raiseTo: null, reason: `no width above ${input.maxWidth} was measured; keep the cap` }
  }
  const candidates = beyond.filter(
    (row) =>
      atCap.wallMs > 0 &&
      (atCap.wallMs - row.wallMs) / atCap.wallMs >= MIN_USEFUL_GAIN &&
      row.providerWaitShare <= MAX_PROVIDER_WAIT_SHARE &&
      row.auditPassRate !== null &&
      row.auditPassRate >= 1 &&
      row.falsePass === 0 &&
      row.escapedDefects === 0,
  )
  if (candidates.length === 0) {
    const best = [...beyond].sort((a, b) => a.wallMs - b.wallMs)[0]
    const gain = best ? (atCap.wallMs - best.wallMs) / atCap.wallMs : 0
    return {
      current: input.maxWidth,
      raiseTo: null,
      reason: `widths above ${input.maxWidth} improve wall time by at most ${(Math.max(0, gain) * 100).toFixed(1)}% but fail the provider-wait/defect guards; keep the cap at ${input.maxWidth}`,
    }
  }
  const best = [...candidates].sort((a, b) => a.wallMs - b.wallMs || a.width - b.width)[0]
  if (!best) return { current: input.maxWidth, raiseTo: null, reason: `no width above ${input.maxWidth} passed the guards` }
  return {
    current: input.maxWidth,
    raiseTo: best.width,
    reason: `width ${best.width} cuts wall time ${(((atCap.wallMs - best.wallMs) / atCap.wallMs) * 100).toFixed(1)}% versus the cap ${input.maxWidth} with provider wait share ${(best.providerWaitShare * 100).toFixed(1)}% and zero false-PASS/escaped defects`,
  }
}

/** Run the full 4/6/8 (+10/12) comparison over one item set. */
export function runWidthBenchmark(input: WidthBenchmarkInput = {}): WidthBenchmarkResult {
  const widths = normalizedWidths(input.widths)
  const baseWidth = input.baseWidth ?? 4
  const maxWidth = input.maxWidth ?? ROADMAP_PARALLEL_MAX
  if (!widths.includes(baseWidth)) throw new Error(`benchmark widths must include the baseline width ${baseWidth}`)
  const items = input.items ?? buildSyntheticItemSet()
  const limits = { ...resolveGovernorLimits({}, {}), ...(input.limits ?? {}) }
  const epoch = input.epoch ?? WIDTH_BENCHMARK_EPOCH
  const runs = widths.map((width) =>
    simulateWidth({ width, items, limits, auditFailures: input.auditFailures, epoch }),
  )
  const orderedRuns = [...runs].sort((a, b) => a.width - b.width)
  const baseRun = orderedRuns.find((run) => run.width === baseWidth)
  if (!baseRun) throw new Error(`baseline width ${baseWidth} did not run`)
  const rows: WidthRow[] = []
  let previousWall: number | null = null
  for (const run of orderedRuns) {
    rows.push(rowFor(run, baseRun.wallMs, previousWall))
    previousWall = run.wallMs
  }
  const saturation = detectSaturation(rows)
  const recommendation = recommendWidth({ rows, saturation, baseWidth, maxWidth })
  const cap = decideCap({ rows, maxWidth })
  return {
    version: WIDTH_BENCHMARK_VERSION,
    itemCount: items.length,
    itemSetHash: itemSetHash(items),
    seed: WIDTH_BENCHMARK_SEED,
    epoch,
    limits: {
      heavyConcurrency: limits.heavyConcurrency,
      providerConcurrency: limits.providerConcurrency,
      providerPerHour: limits.providerPerHour,
      providerMaxRetries: limits.providerMaxRetries,
      providerBaseBackoffMs: limits.providerBaseBackoffMs,
      providerMaxBackoffMs: limits.providerMaxBackoffMs,
    },
    baseWidth,
    maxWidth,
    widths: orderedRuns.map((run) => run.width),
    runs: orderedRuns,
    rows,
    saturation,
    recommendation,
    cap,
  }
}

// ── Rendering ──────────────────────────────────────────────────────────────

function percent(value: number | null): string {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`
}

function number(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—"
}

export function renderWidthReport(result: WidthBenchmarkResult): string {
  const lines: string[] = []
  lines.push("Harness width benchmark — deterministic synthetic model")
  lines.push(`  item set: ${result.itemCount} item(s), hash ${result.itemSetHash}, seed 0x${result.seed.toString(16)}`)
  lines.push(
    `  governor: heavy=${result.limits.heavyConcurrency} provider=${result.limits.providerConcurrency} provider/h=${result.limits.providerPerHour} retries=${result.limits.providerMaxRetries}`,
  )
  lines.push(`  baseline width: ${result.baseWidth} (pre-change); production cap: ${result.maxWidth}`)
  lines.push("")
  const header = ["width", "wall", "items/h", "vs base", "vs prev", "prov wait", "429", "heavy wait", "load mean/peak", "audit", "false-PASS", "escaped", "retries", "peak slots", "p50 worker", "p90 worker"]
  const rows = result.rows.map((row) => [
    String(row.width),
    formatDuration(row.wallMs),
    row.throughputPerHour === null ? "—" : row.throughputPerHour.toFixed(2),
    `${(row.gainVsBase * 100).toFixed(1)}%`,
    row.gainVsPrevious === null ? "—" : `${(row.gainVsPrevious * 100).toFixed(1)}%`,
    formatDuration(row.providerWaitMs),
    String(row.providerRateLimits),
    formatDuration(row.heavyWaitMs),
    `${number(row.loadMean)}/${number(row.loadPeak)}`,
    percent(row.auditPassRate),
    String(row.falsePass),
    String(row.escapedDefects),
    String(row.retries),
    String(row.peakInFlight),
    formatDuration(row.workerP50Ms),
    formatDuration(row.workerP90Ms),
  ])
  const widths = header.map((cell, index) => Math.max(cell.length, ...rows.map((row) => row[index].length)))
  const render = (row: string[]) =>
    "  " +
    row
      .map((cell, index) => (index === 0 ? cell.padEnd(widths[index]) : cell.padStart(widths[index])))
      .join("  ")
  lines.push(render(header))
  for (const row of rows) lines.push(render(row))
  lines.push("")
  lines.push(`  saturation: ${result.saturation.width === null ? "none" : `width ${result.saturation.width}`} — ${result.saturation.reason}`)
  lines.push(
    `  recommendation: ${result.recommendation.changed ? `change default ${result.recommendation.baseWidth} -> ${result.recommendation.recommendedWidth}` : `keep default ${result.recommendation.baseWidth}`} — ${result.recommendation.reason}`,
  )
  lines.push(
    `  ROADMAP_PARALLEL_MAX: ${result.cap.current}${result.cap.raiseTo === null ? " (keep)" : ` (raise to ${result.cap.raiseTo})`} — ${result.cap.reason}`,
  )
  lines.push("")
  lines.push("  provider rateLimits are external 429s. The governor admits at most provider slots,")
  lines.push("  so extra width appears as provider queue wait, not as a 429 storm.")
  return lines.join("\n")
}

export function renderWidthMarkdown(result: WidthBenchmarkResult): string {
  const lines: string[] = []
  lines.push("| width | wall | items/h | vs base | vs prev | provider wait | share | 429 | heavy wait | load mean/peak | audit pass | false-PASS | escaped | retries | peak slots | p50 worker | p90 worker |")
  lines.push("|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
  for (const row of result.rows) {
    lines.push(
      `| ${row.width} | ${formatDuration(row.wallMs)} | ${row.throughputPerHour === null ? "—" : row.throughputPerHour.toFixed(2)} | ${(row.gainVsBase * 100).toFixed(1)}% | ${row.gainVsPrevious === null ? "—" : `${(row.gainVsPrevious * 100).toFixed(1)}%`} | ${formatDuration(row.providerWaitMs)} | ${percent(row.providerWaitShare)} | ${row.providerRateLimits} | ${formatDuration(row.heavyWaitMs)} | ${number(row.loadMean)}/${number(row.loadPeak)} | ${percent(row.auditPassRate)} | ${row.falsePass} | ${row.escapedDefects} | ${row.retries} | ${row.peakInFlight} | ${formatDuration(row.workerP50Ms)} | ${formatDuration(row.workerP90Ms)} |`,
    )
  }
  lines.push("")
  lines.push(`- **Saturation:** ${result.saturation.width === null ? "none" : `width ${result.saturation.width}`} — ${result.saturation.reason}`)
  lines.push(
    `- **Recommendation:** ${result.recommendation.changed ? `change default ${result.recommendation.baseWidth} → ${result.recommendation.recommendedWidth}` : `keep default ${result.recommendation.baseWidth}`} — ${result.recommendation.reason}`,
  )
  lines.push(
    `- **ROADMAP_PARALLEL_MAX:** ${result.cap.current}${result.cap.raiseTo === null ? " (keep)" : ` → ${result.cap.raiseTo}`} — ${result.cap.reason}`,
  )
  return lines.join("\n")
}

interface WidthBenchmarkCliIO {
  out: (text: string) => void
  err: (text: string) => void
}

export function parseWidthList(value: string | undefined): number[] | undefined {
  if (!value) return undefined
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  if (parts.length === 0) throw new Error("--widths requires at least one number")
  const widths = parts.map((part) => {
    if (!/^\d+$/.test(part)) throw new Error(`invalid width "${part}"`)
    const width = Number(part)
    if (!Number.isInteger(width) || width < 1) throw new Error(`invalid width "${part}"`)
    return width
  })
  return [...new Set(widths)].sort((a, b) => a - b)
}

export function runWidthBenchmarkCli(input: {
  widths?: string
  base?: string
  max?: string
  json?: boolean
  markdown?: boolean
  io?: WidthBenchmarkCliIO
}): number {
  const io = input.io ?? { out: (text) => process.stdout.write(`${text}\n`), err: (text) => process.stderr.write(`${text}\n`) }
  try {
    const widths = parseWidthList(input.widths)
    // Default baseline is the width the decision moved off (4), not the current
    // default: the committed report must stay reproducible after the change.
    const baseWidth = input.base === undefined ? 4 : Number(input.base)
    const maxWidth = input.max === undefined ? ROADMAP_PARALLEL_MAX : Number(input.max)
    if (!Number.isInteger(baseWidth) || baseWidth < 1) throw new Error(`invalid --base "${input.base}"`)
    if (!Number.isInteger(maxWidth) || maxWidth < 1) throw new Error(`invalid --max "${input.max}"`)
    const result = runWidthBenchmark({ widths, baseWidth, maxWidth })
    if (input.json) io.out(JSON.stringify(result, null, 2))
    else if (input.markdown) io.out(renderWidthMarkdown(result))
    else io.out(renderWidthReport(result))
    return 0
  } catch (error) {
    io.err(`benchmark-width: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
}
