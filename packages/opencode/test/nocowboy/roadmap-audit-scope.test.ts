import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Agent } from "../../src/agent/agent"
import * as Truncate from "../../src/tool/truncate"
import { agentStub, truncateStub } from "../fixture/service-stubs"
import { GoalService, auditAttemptNeeded, nextInterruptedStreak } from "../../src/nocowboy/session/goal"
import { Autopilot } from "../../src/nocowboy/session/autopilot"
import {
  computeAuditScope,
  countDirectives,
  resolveAuditMode,
  type ScopeFeature,
} from "../../src/nocowboy/roadmap/audit-scope"
import {
  auditTimeoutMs,
  describeSkippedDirectives,
  formatResult,
  head,
  readAuditMetrics,
  run,
  runIfDue,
} from "../../src/nocowboy/roadmap/audit"
import {
  effectiveLast,
  escalationNeeded,
  latestAttempt,
  readAuditAttempts,
  recordAuditAttempt,
} from "../../src/nocowboy/roadmap/audit-attempts"
import { MemoryAdapter } from "../../src/nocowboy/memory-adapter"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    CrossSpawnSpawner.defaultLayer,
    Layer.succeed(Truncate.Service, truncateStub()),
    Layer.succeed(Agent.Service, agentStub()),
  ),
)

const saved = {
  goals: process.env.NOCOWBOY_GOALS_DIR,
  locks: process.env.NOCOWBOY_AUDIT_LOCK_DIR,
  metrics: process.env.NOCOWBOY_AUDIT_METRICS_DIR,
  attempts: process.env.NOCOWBOY_AUDIT_ATTEMPTS_DIR,
  timeout: process.env.NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS,
}
const originalMemoryEndpoint = MemoryAdapter.url()
afterEach(() => {
  MemoryAdapter.setEndpoint(originalMemoryEndpoint)
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  restore("NOCOWBOY_GOALS_DIR", saved.goals)
  restore("NOCOWBOY_AUDIT_LOCK_DIR", saved.locks)
  restore("NOCOWBOY_AUDIT_METRICS_DIR", saved.metrics)
  restore("NOCOWBOY_AUDIT_ATTEMPTS_DIR", saved.attempts)
  restore("NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS", saved.timeout)
})

function setup(root: string, features: Array<Record<string, unknown> & { id: string; status: string }>): void {
  process.env.NOCOWBOY_GOALS_DIR = path.join(root, ".goals")
  process.env.NOCOWBOY_AUDIT_LOCK_DIR = path.join(root, ".locks")
  process.env.NOCOWBOY_AUDIT_METRICS_DIR = path.join(root, ".metrics")
  process.env.NOCOWBOY_AUDIT_ATTEMPTS_DIR = path.join(root, ".attempts")
  // A stuck audit files a P1 through the memory endpoint. Never let a test
  // touch the developer's live NUTAUSIK: point it at a closed port.
  MemoryAdapter.setEndpoint("http://127.0.0.1:1/mcp")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ versions: [], features }))
  mkdirSync(path.join(root, "scripts"), { recursive: true })
  // A marker proves whether the whole-project verifier was asked to run at all.
  writeFileSync(
    path.join(root, "scripts", "verify-roadmap.ts"),
    'import { writeFileSync } from "node:fs"\nwriteFileSync("verifier-ran", "yes")\nprocess.exit(0)\n',
  )
}

function roadmap(root: string): any {
  return JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
}

const merged = (id: string, verify: unknown = ["true"], extra: Record<string, unknown> = {}) => ({
  id,
  status: "merged",
  verify,
  ...extra,
})

// A real `done` row carries a completed review; without it the audit
// deliberately treats a hand-written done as unreviewed and normalizes it back
// to merged.
const done = (id: string, verify: unknown = ["true"], extra: Record<string, unknown> = {}) => ({
  id,
  status: "done",
  verify,
  review: {
    started_at: "2026-01-01T00:00:00.000Z",
    completed_at: "2026-01-01T00:00:01.000Z",
    audit: { ok: true, at: "2026-01-01T00:00:01.000Z", mode: "full" },
  },
  ...extra,
})

describe("audit timeout", () => {
  test("defaults to ten minutes — a long audit has a visible ceiling", () => {
    delete process.env.NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS
    expect(auditTimeoutMs()).toBe(10 * 60 * 1000)
  })

  test("honours the env override and refuses an unusable value", () => {
    process.env.NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS = "120000"
    expect(auditTimeoutMs()).toBe(120000)
    process.env.NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS = "10"
    expect(auditTimeoutMs()).toBe(10 * 60 * 1000)
  })
})

describe("computeAuditScope", () => {
  const rows: ScopeFeature[] = [
    { id: "done-1", status: "done", verify: ["true"] },
    { id: "done-2", status: "done", verify: ["true"] },
    { id: "m-new", status: "merged", verify: ["true"] },
    { id: "m-audited", status: "merged", verify: ["true"], review: { audit: { ok: true } } },
    { id: "dep-done", status: "done", verify: ["true"], depends_on: ["m-new"] },
    { id: "dep-planned", status: "planned", verify: ["true"], depends_on: ["m-new"] },
    { id: "unrelated", status: "planned", verify: ["true"], depends_on: ["done-1"] },
  ]

  test("full covers every done and merged feature", () => {
    const scope = computeAuditScope(rows, { mode: "full" })
    expect(scope.mode).toBe("full")
    expect(scope.features).toEqual(["done-1", "done-2", "m-new", "m-audited", "dep-done"])
    expect(scope.mergedSinceLast).toEqual([])
    expect(scope.dependents).toEqual([])
    expect(scope.reason).toContain("completion audit")
  })

  test("scoped covers merged-since-last plus its one-hop dependents only", () => {
    const scope = computeAuditScope(rows, { mode: "scoped" })
    expect(scope.mode).toBe("scoped")
    expect(scope.mergedSinceLast).toEqual(["m-new"])
    // A done dependent is re-verified; a planned one is not work that can claim
    // a regression, and an unrelated feature is not in the scope at all.
    expect(scope.dependents).toEqual(["dep-done"])
    expect(scope.features).toEqual(["m-new", "dep-done"])
    expect(scope.reason).toContain("m-new")
    expect(scope.reason).toContain("dep-done")
    // Deterministic: the same tree yields the same scope.
    expect(computeAuditScope(rows, { mode: "scoped" })).toEqual(scope)
  })

  test("scoped is empty when every merged feature already has a verdict", () => {
    const scope = computeAuditScope(
      [{ id: "a", status: "merged", verify: ["true"], review: { audit: { ok: true } } }],
      { mode: "scoped" },
    )
    expect(scope.features).toEqual([])
    expect(scope.mergedSinceLast).toEqual([])
  })

  test("completion covers every merged row, audited or not, plus one-hop dependents", () => {
    const scope = computeAuditScope(rows, { mode: "completion" })
    expect(scope.mode).toBe("completion")
    // `m-audited` already carries a scoped early signal, but only the completion
    // audit can promote it, so it is in scope too.
    expect(scope.mergedSinceLast).toEqual(["m-new", "m-audited"])
    expect(scope.dependents).toEqual(["dep-done"])
    expect(scope.features).toEqual(["m-new", "m-audited", "dep-done"])
    expect(scope.reason).toContain("completion audit")
  })

  test("the scoped directive count is strictly smaller than the full one", () => {
    const full = computeAuditScope(rows, { mode: "full" })
    const scoped = computeAuditScope(rows, { mode: "scoped" })
    expect(countDirectives(rows, scoped.features)).toBeLessThan(countDirectives(rows, full.features))
  })
})

describe("scoped audit run", () => {
  it.live("verifies only the scope, never the project verifier, and does not promote", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        merged("a"),
        { id: "b", status: "planned", depends_on: ["a"], verify: ["true"] },
        done("done-1"),
      ])

      const result = yield* Effect.promise(() => run({ root, mode: "scoped", fullReport: false }))
      expect(result.ok).toBe(true)
      expect(result.mode).toBe("scoped")
      expect(result.promoted).toEqual([])
      expect(result.scope).toMatchObject({ mergedSinceLast: ["a"], dependents: [] })
      expect(result.scope?.features).toEqual(["a"])
      // A scoped audit executes the scope's directives in-process; the
      // whole-project verifier is the expensive half and must not run.
      expect(existsSync(path.join(root, "verifier-ran"))).toBe(false)
      const feature = roadmap(root).features.find((item: any) => item.id === "a")
      expect(feature.status).toBe("merged")
      expect(feature.review.audit).toMatchObject({ ok: true, mode: "scoped" })
      expect(feature.review.audit.scope.features).toEqual(["a"])
      expect(formatResult(result, { root })).toContain("Scoped completion audit")
      expect(formatResult(result, { root })).toContain("early signal")
    }),
  )

  it.live("the explicit full sweep also promotes and runs the project verifier", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a"), done("done-1")])

      const scoped = yield* Effect.promise(() => run({ root, mode: "scoped", fullReport: false }))
      expect(scoped.ok).toBe(true)
      expect(scoped.promoted).toEqual([])
      expect(roadmap(root).features.find((item: any) => item.id === "a").status).toBe("merged")

      const full = yield* Effect.promise(() => run({ root, mode: "full", fullReport: false }))
      expect(full.ok).toBe(true)
      expect(full.promoted).toEqual(["a"])
      expect(existsSync(path.join(root, "verifier-ran"))).toBe(true)
      expect(roadmap(root).features.some((item: any) => item.id === "a")).toBe(false)
    }),
  )

  it.live("a scoped FAIL returns the failing merged item and re-opens a failing done dependent", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        merged("a", ["true"]),
        done("dep", ["exit 1"], { depends_on: ["a"] }),
        merged("bad", ["exit 1"]),
      ])

      const result = yield* Effect.promise(() => run({ root, mode: "scoped", fullReport: false }))
      expect(result.ok).toBe(false)
      expect(result.promoted).toEqual([])
      expect(result.returned).toEqual(["bad"])
      expect(result.reopened).toEqual(["dep"])
      const features = roadmap(root).features
      expect(features.find((item: any) => item.id === "a").status).toBe("merged")
      // Rework stays merged (a scoped audit never promotes); the done dependent
      // is re-opened as planned.
      expect(features.find((item: any) => item.id === "bad").status).toBe("merged")
      expect(features.find((item: any) => item.id === "dep").status).toBe("in_progress")
      const text = formatResult(result, { root })
      expect(text).toContain("Scoped completion audit")
      // A scoped verdict is never rendered as a full roadmap-wide PASS.
      expect(text).not.toContain("Roadmap-wide audit")
    }),
  )

  it.live("a scoped PASS records the skippable directives instead of pretending to prove them", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a", ["true", { type: "agent", target: "manual-review" }])])

      const result = yield* Effect.promise(() => run({ root, mode: "scoped", fullReport: false }))
      expect(result.ok).toBe(true)
      expect(result.skipped?.map((item) => item.id)).toEqual(["a"])
      const text = formatResult(result, { root })
      expect(text).toContain("skipped directives")
      expect(text).toContain("agent:manual-review")
    }),
  )

  it.live("metrics make the boundary cost measurable and count runs", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        merged("a"),
        ...Array.from({ length: 20 }, (_, index) => done(`done-${index}`)),
      ])

      const scoped = yield* Effect.promise(() => run({ root, mode: "scoped", fullReport: false }))
      expect(scoped.metrics).toMatchObject({ scopeSize: 1, runs: 1, fullRuns: 0, scopedRuns: 1 })
      expect(scoped.metrics!.directives).toBe(1)
      // The full scope would execute 21 directives; the boundary paid for 1.
      const fullScope = computeAuditScope(roadmap(root).features, { mode: "full" })
      expect(countDirectives(roadmap(root).features, fullScope.features)).toBeGreaterThan(scoped.metrics!.directives)

      const full = yield* Effect.promise(() => run({ root, mode: "full", fullReport: false }))
      expect(full.ok).toBe(true)
      const totals = readAuditMetrics(root)
      expect(totals).toMatchObject({ runs: 2, fullRuns: 1, scopedRuns: 1 })
    }),
  )
})

describe("scheduling through a scoped verdict", () => {
  test("a merged prerequisite with a passing audit unlocks its dependent without being done", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "merged", review: { audit: { ok: true, mode: "scoped" } } },
        { id: "b", status: "planned", depends_on: ["a"] },
      ],
    })
    expect(summary.merged).toEqual(["a"])
    expect(summary.done).toBe(0)
    expect(summary.ready).toEqual(["b"])
  })

  test("an unaudited merged prerequisite keeps the dependent closed", () => {
    const summary = Autopilot.roadmapSummaryFrom({
      features: [
        { id: "a", status: "merged" },
        { id: "b", status: "planned", depends_on: ["a"] },
      ],
    })
    expect(summary.merged).toEqual(["a"])
    expect(summary.ready).toEqual([])
  })
})

describe("dependency boundary routing", () => {
  it.live("a boundary runs scoped, then the dependent becomes startable without a promotion", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a"), { id: "b", status: "planned", depends_on: ["a"], verify: ["true"] }])
      const session = "scope-boundary"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)
      GoalService.ensureAuditBase(session, 0)

      // Before the audit: b's prerequisite is merged, not done — nothing ready.
      expect(Autopilot.roadmapSummaryFrom(roadmap(root)).ready).toEqual([])

      const first = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(first.ran).toBe(true)
      expect(first.pending).toBe(false)
      expect(first.text).toContain("SCOPED AUDIT PASSED")
      const recorded = GoalService.get(session)?.audit
      expect(recorded?.mode).toBe("scoped")
      expect(recorded?.scope?.features).toEqual(["a"])

      // The status is still merged, yet the scoped verdict lets the dependent
      // start: done still requires the full completion sweep.
      const summary = Autopilot.roadmapSummaryFrom(roadmap(root))
      expect(summary.merged).toEqual(["a"])
      expect(summary.ready).toEqual(["b"])

      // One verdict per HEAD: the boundary check is not replayed.
      const second = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(second.ran).toBe(false)
    }),
  )

  it.live("the completion boundary promotes merged work without the full sweep", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a")])
      const session = "scope-complete"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)
      GoalService.ensureAuditBase(session, 0)

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(result.ran).toBe(true)
      expect(result.pending).toBe(false)
      expect(GoalService.get(session)?.audit?.mode).toBe("completion")
      expect(result.text).toContain("COMPLETION AUDIT PASSED")
      // The completion audit is bounded by the merged work in flight: the
      // whole-project `--all` verifier never runs on resume/finish.
      expect(existsSync(path.join(root, "verifier-ran"))).toBe(false)
      expect(result.text).toContain("promoted to done: a")
      expect(GoalService.get(session)?.audit?.mode).toBe("completion")
      expect(GoalService.get(session)?.audit?.done).toBe(1)
      expect(GoalService.get(session)?.mergedSinceAudit).toBeUndefined()
    }),
  )

  it.live("a completion audit promotes a merged row that a scoped boundary already covered", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a")])
      // The boundary check records an early signal and leaves the row merged.
      const scoped = yield* Effect.promise(() => run({ root, mode: "scoped", fullReport: false }))
      expect(scoped.ok).toBe(true)
      expect(scoped.promoted).toEqual([])
      expect(roadmap(root).features.find((item: any) => item.id === "a").status).toBe("merged")

      const completion = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(completion.ok).toBe(true)
      expect(completion.mode).toBe("completion")
      expect(completion.promoted).toEqual(["a"])
      expect(existsSync(path.join(root, "verifier-ran"))).toBe(false)
      expect(formatResult(completion, { root })).toContain("Completion audit")
    }),
  )

  it.live("a completion audit returns a merged row whose merge proof is not in the trunk", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      // The recorded merge sha is unknown to this repository.
      setup(root, [merged("a", ["true"], { review: { merged_sha: "0".repeat(40) } })])
      const completion = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(completion.promoted).toEqual([])
      expect(completion.returned).toContain("a")
      expect(completion.warnings.join("\n")).toContain("no commit in the audited trunk")
      // The recorded commit is not in the trunk: the work is genuinely undone,
      // so it re-enters the queue as planned (never a worktree-less in_progress).
      expect(roadmap(root).features.find((item: any) => item.id === "a").status).toBe("planned")
    }),
  )

  it.live("a second merge at a new HEAD re-arms the boundary without re-running the first", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a"), { id: "b", status: "planned", depends_on: ["a"], verify: ["true"] }])
      const session = "scope-rearm"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)
      GoalService.ensureAuditBase(session, 0)

      const first = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(first.ran).toBe(true)
      execFileSync("git", ["commit", "--allow-empty", "-m", "merge b"], { cwd: root })
      writeFileSync(
        path.join(root, "docs", "roadmap.json"),
        JSON.stringify({
          versions: [],
          features: [
            { id: "a", status: "merged", verify: ["true"], review: { audit: { ok: true, mode: "scoped" } } },
            { id: "b", status: "merged", verify: ["true"], depends_on: ["a"] },
            { id: "c", status: "planned", verify: ["true"], depends_on: ["b"] },
          ],
        }),
      )

      const second = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(second.ran).toBe(true)
      const recorded = GoalService.get(session)?.audit
      // Only the new merge is left in scope; the covered one is not re-verified.
      expect(recorded?.scope?.mergedSinceLast).toEqual(["b"])
      expect(recorded?.scope?.features).toEqual(["b"])
    }),
  )
})

describe("one verdict per HEAD per mode", () => {
  test("a scoped verdict at this HEAD is not replayed, but a full verdict may still run", () => {
    const last = { head: "abc", done: 1, ok: false, at: 0, mode: "scoped" as const }
    expect(auditAttemptNeeded({ pending: true, inProgress: [], head: "abc", done: 1, last, mode: "scoped" })).toBe(false)
    expect(auditAttemptNeeded({ pending: true, inProgress: [], head: "abc", done: 1, last, mode: "full" })).toBe(true)
  })

  test("an interrupted attempt retries only while it makes progress", () => {
    const base = { pending: true, inProgress: [] as string[], head: "abc", done: 1 }
    const interrupted = (extra: Record<string, unknown> = {}) => ({
      head: "abc",
      done: 1,
      ok: false,
      at: 0,
      mode: "scoped" as const,
      interrupted: true,
      ...extra,
    })
    // No streak recorded yet: still worth one more try.
    expect(auditAttemptNeeded({ ...base, last: interrupted(), mode: "scoped" })).toBe(true)
    expect(auditAttemptNeeded({ ...base, last: interrupted({ interruptedStreak: 2 }), mode: "scoped" })).toBe(true)
    // Three no-progress interruptions at one (head, done, mode) stop the spin.
    expect(auditAttemptNeeded({ ...base, last: interrupted({ interruptedStreak: 3 }), mode: "scoped" })).toBe(false)
    // A fix commit (new head) or a promotion (new done) re-arms it.
    expect(
      auditAttemptNeeded({ ...base, last: interrupted({ interruptedStreak: 3, head: "def" }), mode: "scoped" }),
    ).toBe(true)
    expect(
      auditAttemptNeeded({ ...base, last: interrupted({ interruptedStreak: 3, done: 2 }), mode: "scoped" }),
    ).toBe(true)
  })

  test("a changed HEAD re-arms the same mode", () => {
    const last = { head: "abc", done: 1, ok: true, at: 0, mode: "scoped" as const }
    expect(auditAttemptNeeded({ pending: true, inProgress: [], head: "def", done: 1, last, mode: "scoped" })).toBe(true)
  })
})

describe("explicit skipped directives", () => {
  test("renders the proofs a refusal would not run", () => {
    const lines = describeSkippedDirectives(
      [
        { id: "b", status: "in_progress", verify: [{ type: "test", path: "test/b.test.ts" }, "bun run check"] },
        { id: "c", status: "in_review", verify: [] },
        { id: "a", status: "done", verify: ["true"] },
      ],
      ["b", "c"],
    )
    expect(lines).toEqual([
      "- b: test:test/b.test.ts",
      "- b: bun run check",
      "- c: no verify directives",
    ])
  })
})

describe("project-level attempt memory", () => {
  it.live("a fresh session inherits three no-progress interruptions and refuses to start the sweep", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a")])
      const current = head(root)
      recordAuditAttempt(root, {
        head: current,
        done: 0,
        ok: false,
        at: Date.now(),
        mode: "completion",
        interrupted: true,
        interruptedReason: "exit 130",
        interruptedStreak: 3,
        scopeSize: 1,
        promoted: 0,
      })

      // A resumed run writes a fresh goal: it carries no audit record of its
      // own, and only the durable project record can stop the repetition.
      const session = "resume-stuck"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const first = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(first.pending).toBe(true)
      expect(first.ran).toBe(false)
      expect(first.text).toContain("COMPLETION AUDIT IS STUCK")
      expect(first.text).toContain("exit 130")

      // The P1 is filed once for the state, not once per turn.
      const attempts = readAuditAttempts(root)
      expect(attempts).toHaveLength(1)
      expect(attempts[0]?.escalated).toBe(true)
      expect(escalationNeeded({ recorded: attempts[0], last: attempts[0]! })).toBe(false)

      const second = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(second.ran).toBe(false)
      expect(readAuditAttempts(root)).toHaveLength(1)
      expect(roadmap(root).features.find((item: any) => item.id === "a").status).toBe("merged")
    }),
  )

  it.live("a new HEAD re-arms the stuck state and promotes the merged work", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a")])
      recordAuditAttempt(root, {
        head: head(root),
        done: 0,
        ok: false,
        at: Date.now(),
        mode: "completion",
        interrupted: true,
        interruptedStreak: 3,
        scopeSize: 1,
      })
      const session = "resume-rearm"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      execFileSync("git", ["commit", "--allow-empty", "-m", "fix the trunk"], { cwd: root })

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(result.ran).toBe(true)
      expect(result.pending).toBe(false)
      const attempts = readAuditAttempts(root)
      expect(attempts).toHaveLength(2)
      expect(attempts[1]?.ok).toBe(true)
      expect(attempts[1]?.promoted).toBe(1)
      expect(GoalService.get(session)?.audit?.ok).toBe(true)
    }),
  )

  it.live("the durable record outranks a stale in-session verdict for the same state", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [])
      const current = head(root)
      recordAuditAttempt(root, {
        head: current,
        done: 1,
        ok: false,
        at: 20,
        mode: "completion",
        interrupted: true,
        interruptedStreak: 3,
      })
      const goalLast = {
        head: current,
        done: 1,
        ok: false,
        at: 10,
        mode: "completion" as const,
        interrupted: true,
        interruptedStreak: 1,
      }
      expect(effectiveLast({ root, goalLast, head: current, done: 1, mode: "completion" })?.interruptedStreak).toBe(3)

      // A scoped PASS at the same trunk state must not hide a failing
      // completion sweep: the guard compares within one mode.
      recordAuditAttempt(root, { head: current, done: 1, ok: true, at: 30, mode: "scoped" })
      expect(effectiveLast({ root, goalLast, head: current, done: 1, mode: "completion" })?.interruptedStreak).toBe(3)
      expect(latestAttempt(readAuditAttempts(root), { head: current, done: 1, mode: "scoped" })?.ok).toBe(true)
    }),
  )
})

describe("progress resets the no-progress guard", () => {
  test("a promotion changes done and the streak starts over", () => {
    const last = {
      head: "abc",
      done: 1,
      ok: false,
      at: 1,
      mode: "completion" as const,
      interrupted: true,
      interruptedStreak: 3,
    }
    // A wave that promoted one feature leaves a different done count: it made
    // progress, so the next interruption is attempt one of a new sequence.
    expect(nextInterruptedStreak({ last, head: "abc", done: 2, mode: "completion", interrupted: true })).toBe(1)
    expect(nextInterruptedStreak({ last, head: "abc", done: 1, mode: "completion", interrupted: true })).toBe(4)
    expect(nextInterruptedStreak({ last, head: "abc", done: 1, mode: "completion", interrupted: false })).toBe(0)
  })
})

// The PM4 incident (2026-11-14): an agent called `completion_audit(action="run")`
// while 87 items were startable, and 37 merged rows were promoted mid-plan. The
// rule below is the canon's "completion-audit runs when the run has drained"
// (`docs/reference/audit-terminology.md`), and every entry point shares it.
describe("resolveAuditMode — the drain gate", () => {
  test("a drained plan runs the requested mode, completion by default", () => {
    expect(resolveAuditMode({ actionable: [] })).toEqual({ ok: true, mode: "completion" })
    expect(resolveAuditMode({ actionable: [], requested: "full" })).toEqual({ ok: true, mode: "full" })
    expect(resolveAuditMode({ actionable: [], requested: "scoped" })).toEqual({ ok: true, mode: "scoped" })
  })

  test("the boundary check is always allowed and never promotes", () => {
    expect(resolveAuditMode({ actionable: ["b"], requested: "scoped" })).toEqual({ ok: true, mode: "scoped" })
  })

  test("a default run mid-plan downgrades to the boundary check with a note", () => {
    const decision = resolveAuditMode({ actionable: ["b", "c"] })
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    expect(decision.mode).toBe("scoped")
    expect(decision.downgradedFrom).toBe("completion")
    expect(decision.note).toContain("2 startable item(s)")
    expect(decision.note).toContain("b, c")
    expect(decision.note).toContain("drained")
  })

  test("an explicit promoting scope is refused while work is startable", () => {
    for (const requested of ["completion", "full"] as const) {
      const decision = resolveAuditMode({ actionable: ["a", "b"], requested })
      expect(decision.ok).toBe(false)
      if (decision.ok) continue
      expect(decision.startable).toEqual(["a", "b"])
      expect(decision.reason).toContain("refused")
      expect(decision.reason).toContain("a, b")
      expect(decision.reason).toContain("only when the run has drained")
      expect(decision.reason).toContain("force=true")
    }
  })

  test("force is the deliberate override", () => {
    expect(resolveAuditMode({ actionable: ["a"], requested: "completion", force: true })).toEqual({
      ok: true,
      mode: "completion",
    })
    expect(resolveAuditMode({ actionable: ["a"], requested: "full", force: true })).toEqual({
      ok: true,
      mode: "full",
    })
    expect(resolveAuditMode({ actionable: ["a"], force: true })).toEqual({ ok: true, mode: "completion" })
  })

  test("a long startable list is sampled, not printed in full", () => {
    const ids = ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9"]
    const decision = resolveAuditMode({ actionable: ids })
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    expect(decision.note).toContain("9 startable item(s)")
    expect(decision.note).toContain("+1 more")
    expect(decision.note).not.toContain("f9")
  })
})
