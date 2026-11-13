import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Agent } from "../../src/agent/agent"
import * as Truncate from "../../src/tool/truncate"
import { GoalService } from "../../src/nocowboy/session/goal"
import { Autopilot } from "../../src/nocowboy/session/autopilot"
import { formatResult, run } from "../../src/nocowboy/roadmap/audit"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    CrossSpawnSpawner.defaultLayer,
    Layer.succeed(Truncate.Service, {
      output: (text: string) => Effect.succeed({ content: text, truncated: false }),
    } as unknown as Truncate.Interface),
    Layer.succeed(Agent.Service, { get: () => Effect.succeed(undefined) } as unknown as Agent.Interface),
  ),
)

const saved = {
  goals: process.env.NOCOWBOY_GOALS_DIR,
  locks: process.env.NOCOWBOY_AUDIT_LOCK_DIR,
  metrics: process.env.NOCOWBOY_AUDIT_METRICS_DIR,
  timeout: process.env.NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS,
  wave: process.env.NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES,
  checkpoint: process.env.NOCOWBOY_ROADMAP_AUDIT_CHECKPOINT_FEATURES,
}
afterEach(() => {
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  restore("NOCOWBOY_GOALS_DIR", saved.goals)
  restore("NOCOWBOY_AUDIT_LOCK_DIR", saved.locks)
  restore("NOCOWBOY_AUDIT_METRICS_DIR", saved.metrics)
  restore("NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS", saved.timeout)
  restore("NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES", saved.wave)
  restore("NOCOWBOY_ROADMAP_AUDIT_CHECKPOINT_FEATURES", saved.checkpoint)
})

function setup(root: string, features: Array<Record<string, unknown> & { id: string; status: string }>): void {
  process.env.NOCOWBOY_GOALS_DIR = path.join(root, ".goals")
  process.env.NOCOWBOY_AUDIT_LOCK_DIR = path.join(root, ".locks")
  process.env.NOCOWBOY_AUDIT_METRICS_DIR = path.join(root, ".metrics")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ versions: [], features }))
  mkdirSync(path.join(root, "scripts"), { recursive: true })
  writeFileSync(
    path.join(root, "scripts", "verify-roadmap.ts"),
    'import { writeFileSync } from "node:fs"\nwriteFileSync("verifier-ran", "yes")\nprocess.exit(0)\n',
  )
}

function roadmap(root: string): any {
  return JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
}

/** A promoted row may already be archived into the finished file. */
function feature(root: string, id: string): any {
  const finishedPath = path.join(root, "docs", "roadmap-finished.json")
  const lists = [roadmap(root).features]
  if (existsSync(finishedPath)) lists.push(JSON.parse(readFileSync(finishedPath, "utf-8")).features ?? [])
  for (const list of lists) {
    const found = (list ?? []).find((item: any) => item.id === id)
    if (found) return found
  }
  return undefined
}

const merged = (id: string, verify: unknown = ["true"], extra: Record<string, unknown> = {}) => ({
  id,
  status: "merged",
  verify,
  ...extra,
})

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

describe("completion audit waves", () => {
  it.live("T1 an interrupted feature is named and never written as a failure", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a", ["exit 130"]), merged("b")])

      const result = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(result.interrupted).toBe(true)
      expect(result.interruptedReason ?? "").not.toBe("")
      expect(result.warnings.join("\n")).toContain("interrupted")
      expect(formatResult(result, { root })).toContain("interrupted:")

      const features = roadmap(root).features
      for (const id of ["a", "b"]) {
        const row = features.find((item: any) => item.id === id)
        expect(row.status).toBe("merged")
        expect(row.review?.audit?.ok).not.toBe(false)
      }
    }),
  )

  it.live("T2 promotion is per feature and durable before a later interruption", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a", ["true"]), merged("b", ["exit 130"]), merged("c", ["true"])])

      const result = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(result.interrupted).toBe(true)
      expect(result.promoted).toEqual(["a"])
      expect(feature(root, "a").status).toBe("done")
      const c = roadmap(root).features.find((item: any) => item.id === "c")
      expect(c.status).toBe("merged")
      expect(c.review?.audit).toBeUndefined()
    }),
  )

  it.live("T3 a bounded wave promotes one feature per run and restarts from the remainder", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      process.env.NOCOWBOY_ROADMAP_AUDIT_WAVE_FEATURES = "1"
      setup(root, [
        merged("a", ["sh -c 'echo a >> runs.log'"]),
        merged("b", ["sh -c 'echo b >> runs.log'"]),
        merged("c", ["sh -c 'echo c >> runs.log'"]),
      ])

      const first = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(first.ok).toBe(true)
      expect(first.promoted).toEqual(["a"])
      expect(first.partial).toBe(true)

      const second = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(second.ok).toBe(true)
      expect(second.promoted).toEqual(["b"])
      expect(second.partial).toBe(true)

      const third = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(third.ok).toBe(true)
      expect(third.promoted).toEqual(["c"])
      expect(third.partial).not.toBe(true)

      const runs = readFileSync(path.join(root, "runs.log"), "utf-8").trim().split("\n")
      expect(runs).toEqual(["a", "b", "c"])
    }),
  )

  it.live("T4 identical directives run once inside a single wave", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        merged("a", ["sh -c 'echo x >> runs.log'"]),
        merged("b", ["sh -c 'echo x >> runs.log'"]),
      ])

      const result = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(result.promoted).toEqual(["a", "b"])
      const runs = readFileSync(path.join(root, "runs.log"), "utf-8").trim().split("\n")
      expect(runs).toEqual(["x"])
    }),
  )

  test("T6 an interrupted verdict keeps its reason and streak", () => {
    const root = path.join("/tmp/nocowboy", `goal-wave-${process.pid}-${Date.now()}`)
    process.env.NOCOWBOY_GOALS_DIR = path.join(root, ".goals")
    GoalService.clear("wave-goal")
    GoalService.set("wave-goal", "roadmap", 0, true, true)
    GoalService.setAudit("wave-goal", {
      done: 1,
      head: "abc",
      ok: false,
      mode: "completion",
      interrupted: true,
      interruptedReason: "signal 2",
      interruptedStreak: 2,
    })
    const audit = GoalService.get("wave-goal")?.audit
    expect(audit?.interrupted).toBe(true)
    expect(audit?.interruptedReason).toBe("signal 2")
    expect(audit?.interruptedStreak).toBe(2)
  })

  test("T7 a stuck interrupted audit escalates instead of telling the model to re-run it", () => {
    const text = Autopilot.auditInstruction({
      pending: true,
      manual: true,
      last: {
        done: 1,
        head: "abc",
        ok: false,
        at: 0,
        mode: "completion",
        interrupted: true,
        interruptedStreak: 3,
        interruptedReason: "timeout after 600000ms",
      },
    })
    expect(text).toContain("P1")
    expect(text).toContain("timeout after 600000ms")
    expect(text).not.toContain('completion_audit(action="run")')
  })

  it.live("T8 a dependency is verified before the feature that depends on it", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      // Roadmap order deliberately lists the dependent first: only a
      // dependency-aware order verifies `a` before `b`.
      setup(root, [
        done("b", ["sh -c 'echo b >> order.log'"], { depends_on: ["a"] }),
        merged("a", ["sh -c 'echo a >> order.log'"]),
      ])

      const result = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(result.promoted).toEqual(["a"])
      const order = readFileSync(path.join(root, "order.log"), "utf-8").trim().split("\n")
      expect(order).toEqual(["a", "b"])
    }),
  )

  it.live("T9 a wave stops before a feature that cannot finish in the remaining budget", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      // 2 s budget, 20 % margin: after the first 1.2 s feature the wave has
      // ~0.8 s left, which cannot hold another 1.2 s feature. Starting it would
      // burn it and yield no verdict — the exact waste a hand-set batch size
      // was working around.
      process.env.NOCOWBOY_ROADMAP_AUDIT_TIMEOUT_MS = "2000"
      setup(root, [
        merged("a", ["sh -c 'sleep 1.2; echo a >> runs.log'"]),
        merged("b", ["sh -c 'sleep 1.2; echo b >> runs.log'"]),
      ])

      const first = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(first.ok).toBe(true)
      expect(first.promoted).toEqual(["a"])
      expect(first.partial).toBe(true)
      expect(first.wave?.processed).toBe(1)
      expect(first.wave?.remaining).toBe(1)
      expect(feature(root, "a").status).toBe("done")
      const b = feature(root, "b")
      expect(b.status).toBe("merged")
      expect(b.review?.audit).toBeUndefined()

      const second = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(second.promoted).toEqual(["b"])
      expect(second.partial).not.toBe(true)
      const runs = readFileSync(path.join(root, "runs.log"), "utf-8").trim().split("\n")
      expect(runs).toEqual(["a", "b"])
    }),
  )
})
