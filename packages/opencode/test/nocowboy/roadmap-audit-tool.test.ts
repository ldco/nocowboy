import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Agent } from "../../src/agent/agent"
import * as Truncate from "../../src/tool/truncate"
import { agentStub, truncateStub } from "../fixture/service-stubs"
import * as Tool from "../../src/tool/tool"
import { InstanceRef } from "../../src/effect/instance-ref"
import { GoalService } from "../../src/nocowboy/session/goal"
import { CompletionAuditTool, resolveAuditCommand } from "../../src/nocowboy/tool/completion-audit"
import {
  auditLockPath,
  formatResult,
  head,
  readProcStartTime,
  reapStaleVerifiers,
  resolveFullAuditCommand,
  run,
  runIfDue,
} from "../../src/nocowboy/roadmap/audit"
import { readAuditAttempts, recordAuditAttempt } from "../../src/nocowboy/roadmap/audit-attempts"
import { MemoryAdapter } from "../../src/nocowboy/memory-adapter"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import * as TaskWorktree from "../../src/nocowboy/roadmap/task-worktree"
import { MERGE_ARTIFACT_VERSION, writeMergeArtifact } from "../../src/nocowboy/roadmap/merge-artifact"

const it = testEffect(
  Layer.mergeAll(
    CrossSpawnSpawner.defaultLayer,
    Layer.succeed(Truncate.Service, truncateStub()),
    Layer.succeed(Agent.Service, agentStub()),
  ),
)

const originalGoals = process.env.NOCOWBOY_GOALS_DIR
const originalLockDir = process.env.NOCOWBOY_AUDIT_LOCK_DIR
const originalAttempts = process.env.NOCOWBOY_AUDIT_ATTEMPTS_DIR
const originalMemoryEndpoint = MemoryAdapter.url()
afterEach(() => {
  MemoryAdapter.setEndpoint(originalMemoryEndpoint)
  if (originalGoals === undefined) delete process.env.NOCOWBOY_GOALS_DIR
  else process.env.NOCOWBOY_GOALS_DIR = originalGoals
  if (originalLockDir === undefined) delete process.env.NOCOWBOY_AUDIT_LOCK_DIR
  else process.env.NOCOWBOY_AUDIT_LOCK_DIR = originalLockDir
  if (originalAttempts === undefined) delete process.env.NOCOWBOY_AUDIT_ATTEMPTS_DIR
  else process.env.NOCOWBOY_AUDIT_ATTEMPTS_DIR = originalAttempts
})

function setup(root: string, features: Array<Record<string, unknown> & { id: string; status: string }>): string {
  const goals = path.join(root, ".goals")
  process.env.NOCOWBOY_GOALS_DIR = goals
  process.env.NOCOWBOY_AUDIT_ATTEMPTS_DIR = path.join(root, ".attempts")
  // A stuck audit files a P1 through the memory endpoint. Never let a test
  // touch the developer's live NUTAUSIK: point it at a closed port.
  MemoryAdapter.setEndpoint("http://127.0.0.1:1/mcp")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  // A merged item is by definition after its review gate: give the fixture a
  // proof unless the test is explicitly about a missing one.
  const proven = features.map((feature) =>
    feature.status === "merged" && feature.verify === undefined ? { ...feature, verify: ["true"] } : feature,
  )
  writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ versions: [], features: proven }))
  mkdirSync(path.join(root, "scripts"), { recursive: true })
  writeFileSync(
    path.join(root, "scripts", "verify-roadmap.ts"),
    'import { readFileSync } from "node:fs"\nprocess.exit(Number(readFileSync(".audit-exit", "utf8").trim()))\n',
  )
  writeFileSync(path.join(root, ".audit-exit"), "0")
  return goals
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}

/** A pid that is guaranteed dead in this namespace. */
function deadPid(): number {
  const max = Number(readFileSync("/proc/sys/kernel/pid_max", "utf8").trim())
  const pid = Number.isFinite(max) && max > 0 ? max + 1 : 2 ** 22 + 1
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ESRCH") return pid
    throw error
  }
  throw new Error(`expected pid ${pid} to be dead`)
}

const context = (sessionID: string) =>
  ({
    sessionID,
    messageID: "msg_test",
    agent: "auto",
    abort: new AbortController().signal,
    messages: [],
    metadata: () => Effect.void,
    ask: () => Effect.void,
  }) as never

const instance = (directory: string) =>
  ({ directory, worktree: directory, project: { id: "test", vcs: "git" } }) as never

describe("the project audit report after a roadmap run", () => {
  it.live("an explicit completion audit runs the completion report automatically", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }])
      const calls: string[] = []
      const result = yield* Effect.promise(() =>
        run({
          root,
          fullReportRunner: async (input) => {
            calls.push(input.root)
            return {
              ok: true,
              cancelled: false,
              exitCode: 0,
              findings: 0,
              confirmed: 0,
              hypothesis: 0,
              unchecked: 0,
              layer: "completion-audit",
              path: path.join(input.root, "docs", "audit", "2026-01-02-completion-audit.md"),
            }
          },
        }),
      )
      expect(result.ok).toBe(true)
      expect(calls).toEqual([root])
      expect(result.fullReport).toEqual({ ok: true, path: path.join(root, "docs", "audit", "2026-01-02-completion-audit.md") })
      expect(formatResult(result, { root })).toContain("completion audit report:")
    }),
  )

  it.live("a pre-flight (active) audit does not pay for the report", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }])
      let calls = 0
      const result = yield* Effect.promise(() =>
        run({
          root,
          scope: "active",
          fullReportRunner: async (input) => {
            calls += 1
            return {
              ok: true,
              cancelled: false,
              exitCode: 0,
              findings: 0,
              confirmed: 0,
              hypothesis: 0,
              unchecked: 0,
              layer: "completion-audit",
              path: path.join(input.root, "docs", "audit", "2026-01-02-completion-audit.md"),
            }
          },
        }),
      )
      expect(result.ok).toBe(true)
      expect(calls).toBe(0)
      expect(result.fullReport).toBeUndefined()
    }),
  )

  it.live("writes docs/audit/<date>-completion-audit.md with the real runner", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }])
      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(true)
      expect(result.fullReport?.ok).toBe(true)
      expect(result.fullReport?.path).toBeDefined()
      expect(existsSync(result.fullReport!.path!)).toBe(true)
      // Deterministic date: the file name matches the last commit date.
      expect(result.fullReport!.path!).toMatch(/docs\/audit\/\d{4}-\d{2}-\d{2}-completion-audit\.md$/)
    }),
  )
})

describe("resolveAuditCommand", () => {
  test("prefers an explicit command, then the repo verifier, then the in-tree CLI", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ncb-audit-cmd-"))
    try {
      expect(resolveAuditCommand(root, "custom verify")).toBe("custom verify")
      expect(resolveAuditCommand(root)).toBeUndefined()

      mkdirSync(path.join(root, "scripts"), { recursive: true })
      writeFileSync(path.join(root, "scripts", "verify-roadmap.ts"), "")
      expect(resolveAuditCommand(root)).toBe("bun run scripts/verify-roadmap.ts --all")
      // The pre-flight scope is the cheap active-plan check.
      expect(resolveAuditCommand(root, undefined, "active")).toBe("bun run scripts/verify-roadmap.ts --changed")

      rmSync(path.join(root, "scripts"), { recursive: true, force: true })
      mkdirSync(path.join(root, "packages", "opencode", "src"), { recursive: true })
      writeFileSync(path.join(root, "packages", "opencode", "src", "index.ts"), "")
      expect(resolveAuditCommand(root)).toBe("bun run --cwd packages/opencode src/index.ts roadmap verify")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("resolveFullAuditCommand", () => {
  test("adopts the full code audit only when the checkout ships the CI entry point", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ncb-full-audit-"))
    try {
      expect(resolveFullAuditCommand(root)).toBeUndefined()
      mkdirSync(path.join(root, "scripts"), { recursive: true })
      writeFileSync(path.join(root, "scripts", "audit-ci.ts"), "")
      expect(resolveFullAuditCommand(root)).toBe("bun run scripts/audit-ci.ts --full")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("audit progress and result formatting", () => {
  test("formatResult reports the verdict, promotions and the failure tail", () => {
    const passed = formatResult(
      {
        ok: true,
        head: "abcdef1234567890",
        done: 2,
        total: 3,
        inProgress: [],
        output: "all green",
        durationMs: 1500,
        promoted: ["a"],
        returned: [],
        warnings: ["note"],
      },
      { root: "/repo", build: "build-1" },
    )
    expect(passed).toContain("Completion audit (whole roadmap) — PASS")
    expect(passed).toContain("root: /repo")
    expect(passed).toContain("build: build-1")
    expect(passed).toContain("promoted to done: a")
    expect(passed).toContain("note")

    const failed = formatResult({
      ok: false,
      head: "",
      done: 0,
      total: 1,
      inProgress: [],
      output: "boom",
      durationMs: 1,
      promoted: [],
      returned: ["a"],
      warnings: [],
    })
    expect(failed).toContain("FAIL")
    expect(failed).toContain("failed the audit (rework, stays merged): a")
    expect(failed).toContain("The audit FAILED")
  })

  it.live("runs the full code audit as part of completion-audit and blocks promotion on its failure", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }])
      writeFileSync(
        path.join(root, "scripts", "audit-ci.ts"),
        'import { readFileSync } from "node:fs"\nprocess.exit(Number(readFileSync(".code-exit", "utf8").trim()))\n',
      )
      writeFileSync(path.join(root, ".code-exit"), "1")
      // The roadmap verifier and the feature's own directive both pass: only
      // the full code audit stands between the merge and `done`.
      const failed = yield* Effect.promise(() => run({ root }))
      expect(failed.ok).toBe(false)
      expect(failed.codeAudit).toMatchObject({ ok: false, exitCode: 1 })
      expect(failed.promoted).toEqual([])
      expect(failed.output).toContain("audit project-audit (code)")
      expect(failed.warnings.join("\n")).toContain("full code audit failed")
      const stillMerged = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      expect(stillMerged.features[0].status).toBe("merged")

      writeFileSync(path.join(root, ".code-exit"), "0")
      const passed = yield* Effect.promise(() => run({ root }))
      expect(passed.ok).toBe(true)
      expect(passed.codeAudit).toMatchObject({ ok: true, exitCode: 0 })
      expect(passed.promoted).toEqual(["a"])
    }),
  )

  it.live("streams verifier output through onProgress while the audit runs", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "done" }])
      writeFileSync(
        path.join(root, "scripts", "verify-roadmap.ts"),
        'console.log("hello-audit"); console.error("warn-audit")\n',
      )

      const chunks: string[] = []
      const result = yield* Effect.promise(() =>
        run({ root, onProgress: (chunk) => chunks.push(chunk) }),
      )

      expect(result.ok).toBe(true)
      const streamed = chunks.join("")
      expect(streamed).toContain("hello-audit")
      expect(streamed).toContain("warn-audit")
    }),
  )
})

describe("RoadmapAudit.runIfDue", () => {
  it.live("runs the audit when in-review work has no startable successor", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged" }])
      const session = "audit-due"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const pass = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(pass.pending).toBe(false)
      expect(pass.ran).toBe(true)
      expect(pass.text).toContain("PASSED")
      expect(GoalService.get(session)?.audit?.ok).toBe(true)
    }),
  )

  it.live("a failed completion audit returns the merged row to work instead of replaying itself", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["exit 1"] }])
      const session = "audit-fail-replay"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const first = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(first.ran).toBe(true)
      expect(first.pending).toBe(true)
      const failed = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      // Rework, not a replay: the code is in the trunk and the next step is a
      // fix, so the row stays merged and the audit is not pending again.
      expect(failed.features.find((feature: any) => feature.id === "a").status).toBe("merged")
      expect(GoalService.get(session)?.audit).toMatchObject({ ok: false, done: 0 })

      // The returned item is WORK now: no audit runs while it is in progress.
      const second = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(second.ran).toBe(false)
      expect(second.pending).toBe(false)

      // The worker fixed it and it was merged again at a new HEAD: the audit is
      // re-armed and promotes it.
      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      const item = active.features.find((feature: any) => feature.id === "a")
      item.status = "merged"
      item.verify = ["true"]
      // A real re-merge rebuilds the review trail, so the failed verdict is gone.
      if (item.review) delete item.review.audit
      writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify(active))
      execFileSync("git", ["commit", "--allow-empty", "-m", "fix a"], { cwd: root })
      const third = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(third.ran).toBe(true)
      expect(third.pending).toBe(false)
      expect(third.text).toContain("promoted to done: a")
    }),
  )

  it.live("pre-flight uses the cheap scoped scope while actionable work remains", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged" }, { id: "b", status: "planned" }])
      const session = "audit-scope-active"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true) // arms the pre-flight

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(result.ran).toBe(true)
      const recorded = GoalService.get(session)?.audit
      expect(recorded?.mode).toBe("scoped")
      // A scoped audit runs the scope's own directives; it never shells out to
      // the whole-project verifier ("--all" or "--changed").
      expect(recorded?.command ?? "").toContain("scoped verify")
      expect(result.pending).toBe(false)
      // The scoped PASS is an early signal: it records the verdict but does NOT
      // promote merged work to done. Only the completion sweep may do that.
      expect(result.text).toContain("SCOPED AUDIT PASSED")
      expect(result.text).toContain("early signal")
      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      const a = active.features.find((feature: any) => feature.id === "a")
      expect(a.status).toBe("merged")
      expect(a.review.audit.mode).toBe("scoped")
      expect(a.review.audit.ok).toBe(true)
      const finished = existsSync(path.join(root, "docs", "roadmap-finished.json"))
        ? JSON.parse(readFileSync(path.join(root, "docs", "roadmap-finished.json"), "utf-8"))
        : { features: [] }
      expect(finished.features.map((feature: any) => feature.id)).not.toContain("a")
    }),
  )

  it.live("completion audit uses the scoped completion scope and never --all", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged" }])
      const session = "audit-scope-all"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(result.ran).toBe(true)
      expect(GoalService.get(session)?.audit?.mode).toBe("completion")
      const command = GoalService.get(session)?.audit?.command ?? ""
      expect(command).toContain("completion verify")
      // Resuming/finishing must never fall back to the whole-archive sweep.
      expect(command).not.toContain("--all")
      expect(existsSync(path.join(root, "verifier-ran"))).toBe(false)
    }),
  )

  it.live("pre-flight audits stale in-review work before successors are dispatched", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged" }, { id: "b", status: "planned" }])
      const session = "audit-ready"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true) // arms the pre-flight

      const preflight = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(preflight.ran).toBe(true)

      // The pre-flight resolved "a"; "b" still being ready does not re-trigger.
      const next = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(next.ran).toBe(false)
    }),
  )

  it.live("does not run while a stage is still in progress", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged" }, { id: "b", status: "in_progress" }])
      const session = "audit-inprogress"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(result.pending).toBe(false)
      expect(result.ran).toBe(false)
    }),
  )

  it.live("refuses to promote a merged item with no runnable proof", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [])
      // A merged item with verify: [] — the exact false-positive the audit used
      // to promote. It must return to in_progress, never to done.
      writeFileSync(
        path.join(root, "docs", "roadmap.json"),
        JSON.stringify({
          versions: [],
          features: [
            {
              id: "a",
              status: "merged",
              review: { started_at: "2026-11-06T14:00:00.000Z", merged_at: "2026-11-06T14:01:00.000Z", merged_sha: "abc123" },
            },
          ],
        }),
      )
      const session = "audit-no-proof"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(result.ran).toBe(true)
      const written = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      // A false merge (its commit is not in the trunk) re-enters the queue as
      // planned; the pool will provision real work for it.
      expect(written.features[0].status).toBe("planned")
      expect(result.text).toContain("no runnable verify")
    }),
  )

  it.live("resumes without a project verifier and refuses a merged row with no proof", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      // A roadmap with no scripts/verify-roadmap.ts and no in-tree CLI. The
      // completion audit runs the scope's own directives, so it does not need
      // the whole-project verifier at all; a merged row with no directive still
      // cannot be promoted.
      process.env.NOCOWBOY_GOALS_DIR = path.join(root, ".goals")
      mkdirSync(path.join(root, "docs"), { recursive: true })
      writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ features: [{ id: "a", status: "merged" }] }))
      const session = "audit-no-verifier"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: session, goal: GoalService.get(session) }),
      )
      expect(result.ran).toBe(true)
      // Nothing can be promoted without a proof, and nothing is blamed: the
      // merged row stays merged and is reported as not audited. The project
      // verifier is not needed to say that.
      expect(result.text).toContain("COMPLETION AUDIT PASSED")
      expect(result.text).toContain("have no verifiable proof")
      expect(result.text).toContain("a")
      expect(result.text).not.toContain("could not run")
    }),
  )

  it.live("promotes in-review items on PASS and returns them on FAIL", () =>
    Effect.gen(function* () {
      const passRoot = yield* tmpdirScoped({ git: true })
      setup(passRoot, [{ id: "a", status: "merged" }])
      const passed = yield* Effect.promise(() => run({ root: passRoot }))
      expect(passed.ok).toBe(true)
      expect(passed.promoted).toEqual(["a"])
      expect(JSON.parse(readFileSync(path.join(passRoot, "docs", "roadmap.json"), "utf-8")).features).toEqual([])
      const finished = JSON.parse(
        readFileSync(path.join(passRoot, "docs", "roadmap-finished.json"), "utf-8"),
      ).features
      expect(finished[0].status).toBe("done")
      expect(finished[0].review.audit.ok).toBe(true)

      const failRoot = yield* tmpdirScoped({ git: true })
      setup(failRoot, [{ id: "a", status: "merged" }])
      // The verifier must NAME the failing item: an unattributed failure may not
      // bounce good in-review work (see the self-heal tests below).
      writeFileSync(
        path.join(failRoot, "scripts", "verify-roadmap.ts"),
        'console.log("FAIL a")\nprocess.exit(1)\n',
      )
      const failed = yield* Effect.promise(() => run({ root: failRoot }))
      expect(failed.ok).toBe(false)
      expect(failed.returned).toEqual(["a"])
      const active = JSON.parse(readFileSync(path.join(failRoot, "docs", "roadmap.json"), "utf-8"))
      // Still merged: the row is held for an explicit waiver or a real fix, never
      // turned into a worktree-less in_progress row.
      expect(active.features[0].status).toBe("merged")
      expect(active.features[0].review.audit.ok).toBe(false)
      expect(active.features[0].notes).toContain("Completion audit FAILED")
    }),
  )
})

  it.live("re-opens a failing DONE feature and keeps good in-review work", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "good", status: "merged" }])
      // A done feature, already archived, whose verify directive no longer passes.
      writeFileSync(
        path.join(root, "docs", "roadmap-finished.json"),
        JSON.stringify({ versions: [], features: [{ id: "broken", status: "done" }] }),
      )
      // The verifier contract: report WHICH feature failed.
      writeFileSync(
        path.join(root, "scripts", "verify-roadmap.ts"),
        'console.log("FAIL broken")\nprocess.exit(1)\n',
      )

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.reopened).toEqual(["broken"])
      // The good in-review item must NOT be thrown away for someone else's failure.
      expect(result.returned).toEqual([])

      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      const good = active.features.find((feature: any) => feature.id === "good")
      const broken = active.features.find((feature: any) => feature.id === "broken")
      expect(good.status).toBe("merged")
      // Re-opened as work with a plan, not parked in the queue.
      expect(broken?.status).toBe("in_progress")
      expect(broken?.remediation?.agents).toEqual(["architect", "planner", "worker", "reviewer"])
      expect(broken?.notes).toContain("Completion audit FAILED")

      const finished = JSON.parse(readFileSync(path.join(root, "docs", "roadmap-finished.json"), "utf-8"))
      expect(finished.features.some((feature: any) => feature.id === "broken")).toBe(false)
    }),
  )

  it.live("keeps in-review work when the verifier is killed before it reports", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "good", status: "merged" }])
      // SIGKILL (OOM / external kill) leaves output that ends mid-run: no FAIL
      // line exists, so the failure cannot be attributed to any feature.
      writeFileSync(path.join(root, "scripts", "verify-roadmap.ts"), 'process.kill(process.pid, "SIGKILL")\n')

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.returned).toEqual([])
      expect(result.reopened).toEqual([])
      expect(result.warnings.join("\n")).toContain("interrupted before it finished")

      // The good merged work must survive a verifier that never reached a verdict.
      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      expect(active.features[0].status).toBe("merged")
      expect(active.features[0].review.audit.ok).toBe(false)
    }),
  )

  it.live("keeps in-review work when the audit is cancelled", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "good", status: "merged", verify: ["true"] }])

      const result = yield* Effect.promise(() => run({ root, signal: AbortSignal.abort() }))
      expect(result.ok).toBe(false)
      expect(result.returned).toEqual([])
      expect(result.warnings.join("\n")).toContain("cancelled")

      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      expect(active.features[0].status).toBe("merged")
    }),
  )

  it.live("keeps in-review work when its own verify directive is killed by a signal", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "good", status: "merged", verify: ["kill -9 $$"] }])

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.returned).toEqual([])
      expect(result.warnings.join("\n")).toContain("cancelled")

      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      expect(active.features[0].status).toBe("merged")
    }),
  )

  it.live("returns only the in-review item whose own directive fails when the verifier names nothing", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        { id: "good", status: "merged", verify: ["true"] },
        { id: "bad", status: "merged", verify: ["exit 1"] },
      ])
      // A verifier without the FAIL contract (or one that fails before it can
      // name a feature) exits 1 with no attribution at all.
      writeFileSync(path.join(root, ".audit-exit"), "1")

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.returned).toEqual(["bad"])

      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      const good = active.features.find((feature: any) => feature.id === "good")
      const bad = active.features.find((feature: any) => feature.id === "bad")
      expect(good.status).toBe("merged")
      expect(bad.status).toBe("merged")
    }),
  )

  it.live("does not return a passing in-review item when a sibling fails its own directive", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        { id: "good", status: "merged", verify: ["true"] },
        { id: "bad", status: "merged", verify: ["exit 1"] },
      ])

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.returned).toEqual(["bad"])

      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      expect(active.features.find((feature: any) => feature.id === "good").status).toBe("merged")
      expect(active.features.find((feature: any) => feature.id === "bad").status).toBe("merged")
    }),
  )

describe("completion_audit tool", () => {
  it.live("runs the full roadmap verifier in the trunk and records a passing audit", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "done" }])
      const session = "audit-pass"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)
      GoalService.ensureAuditBase(session, 1)
      GoalService.markMerged(session)

      const info = yield* CompletionAuditTool
      const tool = yield* Tool.init(info)
      const result = yield* tool.execute({ action: "run", scope: "full" }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )

      expect(result.metadata.ok).toBe(true)
      expect(result.output).toContain("completion-audit")
      expect(result.output).toContain("PASS")
      expect(result.output).toContain("build:")
      expect(result.output).toContain("bun run scripts/verify-roadmap.ts")
      const goal = GoalService.get(session)!
      expect(goal.audit?.ok).toBe(true)
      expect(goal.mergedSinceAudit).toBeUndefined()
    }),
  )

  it.live("downgrades the default run to the boundary check while work is startable", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }, { id: "b", status: "planned" }])
      const session = "audit-default-boundary"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const info = yield* CompletionAuditTool
      const tool = yield* Tool.init(info)
      const result = yield* tool.execute({ action: "run" }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )

      expect(result.metadata.ok).toBe(true)
      // A manual call is not a licence to promote merged rows mid-plan: the
      // scoped boundary check runs and the row stays awaiting completion-audit.
      expect(result.output).toContain("Scoped completion audit")
      expect(result.output).toContain("startable item")
      expect(GoalService.get(session)?.audit?.mode).toBe("scoped")
      // The whole-archive sweep is an explicit request only.
      expect(result.output).not.toContain("--all")
      const row = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).features[0]
      expect(row.status).toBe("merged")
    }),
  )

  it.live("promotes merged work only when nothing is startable", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }])
      const session = "audit-drained"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const info = yield* CompletionAuditTool
      const tool = yield* Tool.init(info)
      const result = yield* tool.execute({ action: "run" }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )

      expect(result.metadata.ok).toBe(true)
      expect(result.output).toContain("Completion audit (scoped promotion)")
      expect(GoalService.get(session)?.audit?.mode).toBe("completion")
      expect(JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).features).toEqual([])
    }),
  )

  it.live("refuses an explicit completion sweep while work is startable", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }, { id: "b", status: "planned" }])
      const session = "audit-mid-plan-refusal"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const info = yield* CompletionAuditTool
      const tool = yield* Tool.init(info)
      const result = yield* tool.execute({ action: "run", scope: "completion" }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )

      expect(result.metadata.ok).toBe(false)
      expect(result.metadata.refused).toBe(true)
      expect(result.output).toContain("completion audit refused")
      expect(result.output).toContain("startable item")
      expect(result.output).toContain("force=true")
      // A refusal must not record an audit or move the row.
      expect(GoalService.get(session)?.audit).toBeUndefined()
      const row = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).features[0]
      expect(row.status).toBe("merged")
    }),
  )

  it.live("keeps the gate closed when the whole-roadmap verifier fails", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "done" }])
      writeFileSync(path.join(root, ".audit-exit"), "1")
      const session = "audit-fail"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)
      GoalService.ensureAuditBase(session, 1)
      GoalService.markMerged(session)

      const info = yield* CompletionAuditTool
      const tool = yield* Tool.init(info)
      const result = yield* tool.execute({ action: "run", scope: "full" }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )

      expect(result.metadata.ok).toBe(false)
      expect(result.output).toContain("FAIL")
      const goal = GoalService.get(session)!
      expect(goal.audit?.ok).toBe(false)
      expect(goal.mergedSinceAudit).toBe(1)
    }),
  )

  it.live("refuses to audit while an item is in_progress unless forced", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        { id: "a", status: "done" },
        { id: "b", status: "in_progress", verify: ["bun test test/in-flight.test.ts"] },
        { id: "c", status: "in_review", verify: ["bun run typecheck"] },
      ])
      const session = "audit-in-progress"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)
      GoalService.ensureAuditBase(session, 1)
      GoalService.markMerged(session)

      const info = yield* CompletionAuditTool
      const tool = yield* Tool.init(info)
      const refused = yield* tool.execute({ action: "run" }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )
      expect(refused.metadata.ok).toBe(false)
      expect(refused.output).toContain("in_progress")
      // The refusal must name the proofs it is skipping, not just the ids.
      expect(refused.output).toContain("Directives this audit would NOT run")
      expect(refused.output).toContain("bun test test/in-flight.test.ts")
      expect(refused.output).toContain("bun run typecheck")
      expect(GoalService.get(session)?.audit).toBeUndefined()

      const forced = yield* tool.execute({ action: "run", force: true }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )
      expect(forced.metadata.ok).toBe(true)
      expect(forced.output).toContain("FORCED")
    }),
  )

  it.live("refuses to re-run an audit stuck three times at one state", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }])
      recordAuditAttempt(root, {
        head: head(root),
        done: 0,
        ok: false,
        at: Date.now(),
        mode: "completion",
        interrupted: true,
        interruptedReason: "timeout",
        interruptedStreak: 3,
        scopeSize: 1,
        promoted: 0,
      })
      const session = "audit-stuck"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)

      const info = yield* CompletionAuditTool
      const tool = yield* Tool.init(info)
      const refused = yield* tool.execute({ action: "run" }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )
      expect(refused.metadata.ok).toBe(false)
      expect(refused.output).toContain("COMPLETION AUDIT IS STUCK")
      expect(refused.output).toContain("timeout")
      // The refusal must not invent an attempt or move the roadmap row.
      expect(readAuditAttempts(root)).toHaveLength(1)
      expect(GoalService.get(session)?.audit).toBeUndefined()
      const row = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).features[0]
      expect(row.status).toBe("merged")

      // force is the deliberate override: it runs and records a real attempt.
      const forced = yield* tool.execute({ action: "run", force: true }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )
      expect(forced.metadata.ok).toBe(true)
      expect(readAuditAttempts(root)).toHaveLength(2)
      expect(GoalService.get(session)?.audit?.ok).toBe(true)
    }),
  )

  it.live("status names the durable attempt a resumed run inherits", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged", verify: ["true"] }])
      recordAuditAttempt(root, {
        head: head(root),
        done: 0,
        ok: false,
        at: Date.now(),
        mode: "completion",
        interrupted: true,
        interruptedReason: "exit 130",
        interruptedStreak: 3,
        scopeSize: 43,
        promoted: 0,
      })
      const session = "audit-status-attempt"
      GoalService.clear(session)
      GoalService.set(session, "roadmap", 0, true, true)
      // What a resume inherits from the previous run: an interrupted verdict.
      GoalService.setAudit(session, {
        done: 0,
        head: head(root),
        ok: false,
        mode: "completion",
        interrupted: true,
        interruptedReason: "exit 130",
        interruptedStreak: 3,
      })

      const info = yield* CompletionAuditTool
      const tool = yield* Tool.init(info)
      const result = yield* tool.execute({ action: "status" }, context(session)).pipe(
        Effect.provideService(InstanceRef, instance(root)),
      )
      expect(result.output).toContain("last attempt (project): interrupted #3")
      expect(result.output).toContain("0/43 promoted")
      // The inherited verdict is named as an interruption, not a generic FAIL.
      expect(result.output).toContain("INTERRUPTED #3 (exit 130)")
      expect(result.output).toContain("exit 130")
    }),
  )
})

describe("resume before audit", () => {
  it.live("does not audit merged work while an interrupted stage has an open worktree", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        { id: "a", status: "merged" },
        { id: "b", status: "planned" },
      ])
      const started = yield* Effect.promise(() => TaskWorktree.start({ root, id: "b" }))
      expect(started.ok).toBe(true)

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: "ses_test", goal: { roadmap: true, preflight: true } as never }),
      )
      expect(result.pending).toBe(false)
      expect(result.ran).toBe(false)
      const roadmap = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      expect(roadmap.features.find((feature: any) => feature.id === "a").status).toBe("merged")
    }),
  )

  it.live("does not audit a false merge: reconcile returns it to work before the audit decision", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        {
          id: "a",
          status: "merged",
          review: { started_at: "2026-11-04T00:00:00.000Z", merged_at: "2026-11-04T00:00:00.000Z" },
        },
      ])
      // The branch exists but carries no commits: a false merge from the old
      // crash-recovery path. The audit must not run; reconcile returns it to
      // in_progress and the open worktree blocks the audit.
      const started = yield* Effect.promise(() => TaskWorktree.start({ root, id: "a" }))
      expect(started.ok).toBe(true)

      const result = yield* Effect.promise(() =>
        runIfDue({ root, sessionID: "ses_test", goal: { roadmap: true, preflight: true } as never }),
      )
      expect(result.pending).toBe(false)
      expect(result.ran).toBe(false)
      const roadmap = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      // `reconcile` owns a false merge (no proof at all): it returns the item to
      // in_progress, and the open worktree keeps the audit from running.
      expect(roadmap.features[0].status).toBe("in_progress")
    }),
  )
})

describe("audit promotion is earned and complete", () => {
  it.live("runs the in-review verify directives even when the project verifier only reads done", () =>
    Effect.gen(function* () {
      const passRoot = yield* tmpdirScoped({ git: true })
      setup(passRoot, [{ id: "a", status: "merged", verify: ["test -f proof.txt"] }])
      writeFileSync(path.join(passRoot, "proof.txt"), "ok")
      const passed = yield* Effect.promise(() => run({ root: passRoot }))
      expect(passed.ok).toBe(true)
      expect(passed.promoted).toEqual(["a"])

      const failRoot = yield* tmpdirScoped({ git: true })
      setup(failRoot, [{ id: "a", status: "merged", verify: ["exit 1"] }])
      const failed = yield* Effect.promise(() => run({ root: failRoot }))
      expect(failed.ok).toBe(false)
      expect(failed.promoted).toEqual([])
      expect(failed.returned).toEqual(["a"])
      expect(failed.output).toContain("failed its verify directive")
      // Rework, not a new start: the code is in the trunk, so the row stays merged.
      expect(JSON.parse(readFileSync(path.join(failRoot, "docs", "roadmap.json"), "utf-8")).features[0].status).toBe(
        "merged",
      )
    }),
  )

  it.live("fails when a passing verifier does not promote every in-review item", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged" }])
      // A verifier that exits 0 but changes the state it claims to audit. The
      // audit must not report PASS with promoted: [].
      writeFileSync(
        path.join(root, "scripts", "verify-roadmap.ts"),
        [
          'import { readFileSync, writeFileSync } from "node:fs"',
          'const data = JSON.parse(readFileSync("docs/roadmap.json", "utf8"))',
          'data.features[0].status = "planned"',
          'writeFileSync("docs/roadmap.json", JSON.stringify(data))',
          "process.exit(0)",
        ].join("\n"),
      )
      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.promoted).toEqual([])
      expect(result.warnings.join("\n")).toContain("promotion invariant violated")
    }),
  )

  it.live("refuses to promote a merged item whose recorded commit is not in the trunk", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [
        {
          id: "a",
          status: "merged",
          review: { started_at: "2026-11-04T00:00:00.000Z", merged_sha: "0000000000000000000000000000000000000000" },
        },
      ])
      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.promoted).toEqual([])
      expect(result.returned).toEqual(["a"])
      expect(result.warnings.join("\n")).toContain("no commit in the audited trunk")
      const feature = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).features[0]
      // The recorded commit is not in the trunk: the work is genuinely undone.
      expect(feature.status).toBe("planned")
      expect(feature.notes).toContain("Merge proof failed")
    }),
  )

  it.live("refuses to promote a merged item whose proof is not the complete v2 chain", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf-8" }).trim()
      setup(root, [])
      writeFileSync(
        path.join(root, "docs", "roadmap.json"),
        JSON.stringify({
          versions: [],
          features: [
            {
              id: "a",
              status: "merged",
              verify: ["true"],
              review: { started_at: "2026-11-04T00:00:00.000Z", merged_sha: head },
            },
          ],
        }),
      )
      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.promoted).toEqual([])
      expect(result.returned).toEqual(["a"])
      expect(result.warnings.join("\n")).toContain("no merge-audit artifact")
      const feature = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).features[0]
      expect(feature.status).toBe("planned")
    }),
  )

  it.live("fails closed when the review state cannot be written after a PASS", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged" }])
      writeFileSync(
        path.join(root, "scripts", "verify-roadmap.ts"),
        ['import { writeFileSync } from "node:fs"', 'writeFileSync("docs/roadmap.json", "{ broken")', "process.exit(0)"].join(
          "\n",
        ),
      )
      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.warnings.join("\n")).toContain("could not settle reviews")
    }),
  )
})

describe("orphaned verifier groups", () => {
  async function withRegistry(
    body: (registry: string) => Promise<void>,
  ): Promise<void> {
    const registry = mkdtempSync(path.join(os.tmpdir(), "ncb-verifier-registry-"))
    const previous = process.env.NOCOWBOY_VERIFIER_REGISTRY_DIR
    process.env.NOCOWBOY_VERIFIER_REGISTRY_DIR = registry
    try {
      await body(registry)
    } finally {
      if (previous === undefined) delete process.env.NOCOWBOY_VERIFIER_REGISTRY_DIR
      else process.env.NOCOWBOY_VERIFIER_REGISTRY_DIR = previous
      rmSync(registry, { recursive: true, force: true })
    }
  }

  function spawnGroup(): Bun.Subprocess {
    // `setsid` makes the child a session/group leader, exactly like the
    // detached verifier spawn in audit.ts.
    return Bun.spawn(["setsid", "sleep", "30"], { stdout: "ignore", stderr: "ignore", detached: true })
  }

  it.live("reaps a verifier group whose owning app is dead", () =>
    Effect.promise(() =>
      withRegistry(async (registry) => {
        const verifier = spawnGroup()
        try {
          const starttime = readProcStartTime(verifier.pid)
          expect(typeof starttime).toBe("string")
          const file = path.join(registry, `${verifier.pid}.json`)
          writeFileSync(
            file,
            JSON.stringify({
              pgid: verifier.pid,
              appPid: deadPid(),
              starttime,
              command: "setsid sleep 30",
              root: registry,
              startedAt: new Date().toISOString(),
            }),
          )

          const reaped = await reapStaleVerifiers()
          expect(reaped).toBe(1)
          expect(groupAlive(verifier.pid)).toBe(false)
          expect(existsSync(file)).toBe(false)
        } finally {
          try {
            process.kill(-verifier.pid, "SIGKILL")
          } catch {
            // Already reaped.
          }
        }
      }),
    ),
  )

  it.live("does not kill a group whose start time does not match the record", () =>
    Effect.promise(() =>
      withRegistry(async (registry) => {
        const verifier = spawnGroup()
        try {
          const starttime = readProcStartTime(verifier.pid)
          expect(typeof starttime).toBe("string")
          const file = path.join(registry, `${verifier.pid}.json`)
          writeFileSync(
            file,
            JSON.stringify({
              // A reused pgid: the group leader is a DIFFERENT process now.
              pgid: verifier.pid,
              appPid: deadPid(),
              starttime: String(Number(starttime) + 1),
              command: "setsid sleep 30",
              root: registry,
              startedAt: new Date().toISOString(),
            }),
          )

          const reaped = await reapStaleVerifiers()
          expect(reaped).toBe(0)
          expect(groupAlive(verifier.pid)).toBe(true)
          // The stale entry is dropped even when nothing is killed.
          expect(existsSync(file)).toBe(false)
        } finally {
          try {
            process.kill(-verifier.pid, "SIGKILL")
          } catch {
            // Already gone.
          }
        }
      }),
    ),
  )
})

describe("audit reason", () => {
  it.live("does not surface shell-init stderr as the reason", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "merged" }])
      // `bash -lc` runs the user's profile first; a broken profile prints to
      // stderr, which used to be appended last and became the audit "reason".
      writeFileSync(
        path.join(root, "scripts", "verify-roadmap.ts"),
        [
          'console.log("baseline green")',
          'console.error("/home/ldco/.bash_profile: line 6: /home/ldco/.cargo/env: No such file or directory")',
          "process.exit(1)",
        ].join("\n"),
      )

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      // Back-compat: the combined output still carries both streams.
      expect(result.output).toContain(".bash_profile")

      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      const audit = active.features[0].review?.audit
      expect(audit.ok).toBe(false)
      expect(audit.error).toContain("baseline green")
      expect(audit.error).not.toContain(".bash_profile")
    }),
  )
})

describe("single-flight audit lock", () => {
  it.live("refuses to start while another live audit holds the lock", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "done" }])
      const lockDir = path.join(root, ".audit-locks")
      process.env.NOCOWBOY_AUDIT_LOCK_DIR = lockDir
      mkdirSync(lockDir, { recursive: true })
      // The fake verifier leaves a marker: it must NOT run while the lock is held.
      writeFileSync(
        path.join(root, "scripts", "verify-roadmap.ts"),
        'import { writeFileSync } from "node:fs"\nwriteFileSync("verifier-ran", "yes")\nprocess.exit(0)\n',
      )
      writeFileSync(
        auditLockPath(root),
        JSON.stringify({
          pid: process.pid,
          starttime: readProcStartTime(process.pid),
          root,
          at: new Date().toISOString(),
        }),
      )

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.busy).toBe(true)
      expect(result.error).toContain("already running")
      expect(existsSync(path.join(root, "verifier-ran"))).toBe(false)
      // A refusal must not steal the live owner's lock.
      expect(existsSync(auditLockPath(root))).toBe(true)
    }),
  )

  it.live("reclaims a lock whose owner pid is dead", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "a", status: "done" }])
      const lockDir = path.join(root, ".audit-locks")
      process.env.NOCOWBOY_AUDIT_LOCK_DIR = lockDir
      mkdirSync(lockDir, { recursive: true })
      // A child that has already exited: its pid is dead when the audit starts.
      const child = Bun.spawn(["true"], { stdout: "ignore", stderr: "ignore" })
      yield* Effect.promise(() => child.exited)
      writeFileSync(
        auditLockPath(root),
        JSON.stringify({ pid: child.pid, starttime: "0", root, at: new Date().toISOString() }),
      )
      writeFileSync(
        path.join(root, "scripts", "verify-roadmap.ts"),
        'import { writeFileSync } from "node:fs"\nwriteFileSync("verifier-ran", "yes")\nprocess.exit(0)\n',
      )

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.busy).toBeUndefined()
      expect(result.ok).toBe(true)
      expect(readFileSync(path.join(root, "verifier-ran"), "utf-8")).toBe("yes")
      // The run releases its own lock.
      expect(existsSync(auditLockPath(root))).toBe(false)
    }),
  )
})

describe("audit reason names the failing feature", () => {
  it.live("puts the FAIL id first instead of the trailing passes", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      setup(root, [{ id: "good", status: "merged" }])
      writeFileSync(
        path.join(root, "docs", "roadmap-finished.json"),
        JSON.stringify({ versions: [], features: [{ id: "bundle-budget-payback", status: "done" }] }),
      )
      // The verifier's contract names the culprit, then prints its green tail.
      writeFileSync(
        path.join(root, "scripts", "verify-roadmap.ts"),
        [
          'console.log("FAIL bundle-budget-payback")',
          'console.log("✅ 138 other features pass")',
          'console.log("✅ 139 other features pass")',
          "process.exit(1)",
        ].join("\n"),
      )

      const result = yield* Effect.promise(() => run({ root }))
      expect(result.ok).toBe(false)
      expect(result.reopened).toEqual(["bundle-budget-payback"])

      const active = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      const good = active.features.find((feature: any) => feature.id === "good")
      expect(good.review?.audit?.error.startsWith("FAIL bundle-budget-payback")).toBe(true)
      expect(good.review?.audit?.error.trimStart().startsWith("✅")).toBe(false)

      // A failed done feature is reactivated as WORK with a repair plan, not
      // parked as `planned` to be rediscovered later. No directive evidence
      // means the full ladder: architect -> planner -> worker -> reviewer.
      const reopened = active.features.find((feature: any) => feature.id === "bundle-budget-payback")
      expect(reopened?.status).toBe("in_progress")
      expect(reopened?.remediation?.attempts).toBe(1)
      expect(reopened?.remediation?.agents).toEqual(["architect", "planner", "worker", "reviewer"])
      expect(reopened?.notes).toContain("FAIL bundle-budget-payback")
    }),
  )
})

it.live("completion-audit reports an active sandbox waiver from the merge proof", () =>
  Effect.gen(function* () {
    const root = yield* tmpdirScoped({ git: true })
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf-8" }).trim()
    const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf-8" }).trim()
    setup(root, [])
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      JSON.stringify({
        versions: [],
        features: [
          {
            id: "a",
            status: "merged",
            verify: ["true"],
            review: { started_at: "2026-11-04T00:00:00.000Z", merged_sha: head },
          },
        ],
      }),
    )
    const written = writeMergeArtifact(root, {
      version: MERGE_ARTIFACT_VERSION,
      feature: "a",
      review: {
        verdict: "APPROVED",
        reviewer: { agent: "reviewer", model: "vendor-b/model" },
        author: { agent: "worker", model: "vendor-a/model" },
        reviewed_tree: tree,
        ac: [{ id: "AC1", status: "pass", evidence: "sandbox waiver test" }],
        checks: [],
        at: "2026-11-04T00:00:00.000Z",
      },
      verify: {
        tree,
        commands: [{ cmd: "true", exit: 0, duration_ms: 1 }],
        at: "2026-11-04T00:00:00.000Z",
        source: "finish",
      },
      merge: {
        branch: "task/a",
        merged_sha: head,
        head,
        tree,
        at: "2026-11-04T00:00:00.000Z",
        checks: [{ name: "tree-matches-branch", ok: true }],
      },
      sandbox: {
        mode: "off",
        network: { mode: "allowlist", allow: ["registry.npmjs.org"] },
        env_scrubbed: [],
        waiver: { owner: "nikita", reason: "hotfix only", expires: "2099-01-01" },
        applied_by: "start",
        at: "2026-11-04T00:00:00.000Z",
      },
    })
    expect(written.ok).toBe(true)

    const result = yield* Effect.promise(() => run({ root }))
    const warnings = result.warnings.join("\n")
    expect(warnings).toContain("sandbox waiver(s) in effect")
    expect(warnings).toContain("owner: nikita")
    expect(warnings).toContain("expires: 2099-01-01")
  }),
)
