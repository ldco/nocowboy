// The promotion drain gate, at the one place that actually settles rows.
//
// `resolveAuditMode` guards the entry points; this suite pins the second line:
// `run({ mode: "completion" })` must never promote while the plan can still
// start work, even when the caller already passed a gate on a stale snapshot.
// The PM4 incident of 2026-11-14 promoted 39 merged rows with 18 startable.

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import path from "node:path"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Agent } from "../../../src/agent/agent"
import * as Truncate from "../../../src/tool/truncate"
import { agentStub, truncateStub } from "../../fixture/service-stubs"
import { run } from "../../../src/nocowboy/roadmap/audit"
import { guardPromotionMode, requestedMode } from "../../../src/nocowboy/roadmap/promotion-gate"
import { tmpdirScoped } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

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
}
afterEach(() => {
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  restore("NOCOWBOY_GOALS_DIR", saved.goals)
  restore("NOCOWBOY_AUDIT_LOCK_DIR", saved.locks)
  restore("NOCOWBOY_AUDIT_METRICS_DIR", saved.metrics)
  restore("NOCOWBOY_AUDIT_ATTEMPTS_DIR", saved.attempts)
})

function setup(root: string, features: Array<Record<string, unknown> & { id: string; status: string }>): void {
  process.env.NOCOWBOY_GOALS_DIR = path.join(root, ".goals")
  process.env.NOCOWBOY_AUDIT_LOCK_DIR = path.join(root, ".locks")
  process.env.NOCOWBOY_AUDIT_METRICS_DIR = path.join(root, ".metrics")
  process.env.NOCOWBOY_AUDIT_ATTEMPTS_DIR = path.join(root, ".attempts")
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

const merged = (id: string, verify: unknown = ["true"], extra: Record<string, unknown> = {}) => ({
  id,
  status: "merged",
  verify,
  ...extra,
})

describe("requestedMode", () => {
  test("an explicit mode wins over the legacy scope", () => {
    expect(requestedMode({ mode: "scoped", scope: "all" })).toBe("scoped")
    expect(requestedMode({ mode: "completion", scope: "active" })).toBe("completion")
  })

  test("the legacy scope maps: active is the boundary check, all is the sweep", () => {
    expect(requestedMode({ scope: "active" })).toBe("scoped")
    expect(requestedMode({ scope: "all" })).toBe("full")
    expect(requestedMode({})).toBe("full")
  })
})

describe("guardPromotionMode", () => {
  test("a drained plan may promote", () => {
    const guard = guardPromotionMode({ mode: "completion", actionable: [] })
    expect(guard).toEqual({ mode: "completion", degraded: false })
  })

  test("startable work downgrades the promotion to the boundary check", () => {
    const guard = guardPromotionMode({ mode: "completion", actionable: ["b", "c"] })
    expect(guard.mode).toBe("scoped")
    expect(guard.degraded).toBe(true)
    expect(guard.note).toContain("2 startable item(s) remain")
    expect(guard.note).toContain("only when the run has drained")
  })

  test("a non-promoting mode is never touched", () => {
    expect(guardPromotionMode({ mode: "scoped", actionable: ["b"] })).toEqual({ mode: "scoped", degraded: false })
    expect(guardPromotionMode({ mode: "full", actionable: ["b"] })).toEqual({ mode: "full", degraded: false })
  })

  test("names up to eight startable items instead of an unbounded list", () => {
    const ids = Array.from({ length: 12 }, (_, index) => `item-${index}`)
    expect(guardPromotionMode({ mode: "completion", actionable: ids }).note).toContain("12 startable item(s) remain")
  })
})

describe("a completion audit inside the lock", () => {
  it.live("refuses to promote while the plan can still start work", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a"), { id: "b", status: "planned", verify: ["true"] }])

      const result = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(result.mode).toBe("scoped")
      expect(result.promoted).toEqual([])
      expect(result.warnings.join("\n")).toContain("promotion refused mid-plan: 1 startable item(s) remain")
      // The scoped audit records the early signal and leaves the row merged.
      const rows = roadmap(root).features
      expect(rows.find((item: any) => item.id === "a").status).toBe("merged")
      expect(rows.find((item: any) => item.id === "a").review.audit.mode).toBe("scoped")
      expect(rows.find((item: any) => item.id === "b").status).toBe("planned")
      // The whole-project verifier belongs to a full sweep and must not run.
      expect(existsSync(path.join(root, "verifier-ran"))).toBe(false)
    }),
  )

  it.live("promotes when nothing is startable", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [merged("a")])

      const result = yield* Effect.promise(() => run({ root, mode: "completion", fullReport: false }))
      expect(result.mode).toBe("completion")
      expect(result.promoted).toEqual(["a"])
      expect(result.warnings.join("\n")).not.toContain("promotion refused mid-plan")
    }),
  )
})
