import { describe, expect } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import { Agent } from "../../src/agent/agent"
import { LSP } from "../../src/lsp/lsp"
import * as Truncate from "../../src/tool/truncate"
import { InstanceRef } from "../../src/effect/instance-ref"
import { WorktreeTool } from "../../src/nocowboy/tool/worktree"
import { GoalService } from "../../src/nocowboy/session/goal"
import { writeReviewSection, worktreeTree } from "../../src/nocowboy/roadmap/merge-artifact"
import { emptySlotPool, readSlotPool, writeSlotPool } from "../../src/nocowboy/roadmap/slot-pool"
import { worktreePath } from "../../src/nocowboy/roadmap/task-worktree"
import * as Tool from "../../src/tool/tool"
import { tmpdirScoped } from "../fixture/fixture"
import { TestConfig } from "../fixture/config"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    CrossSpawnSpawner.defaultLayer,
    TestConfig.layer(),
    Layer.succeed(Truncate.Service, {
      output: (text: string) => Effect.succeed({ content: text, truncated: false }),
    } as unknown as Truncate.Interface),
    Layer.succeed(Agent.Service, { get: () => Effect.succeed(undefined) } as unknown as Agent.Interface),
    Layer.succeed(LSP.Service, { stopWithin: () => Effect.succeed(0) } as unknown as LSP.Interface),
  ),
)

const ctx = (directory: string) =>
  ({ directory, worktree: directory, project: { id: "test", vcs: "git" } }) as never

const toolCtx = (sessionID: string) =>
  ({
    sessionID,
    messageID: "msg_test",
    agent: "auto",
    abort: new AbortController().signal,
    messages: [],
    metadata: () => Effect.void,
    ask: () => Effect.void,
  }) as never

function seedRoadmap(root: string, features: Array<Record<string, unknown>>): void {
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [], features: features, status_model: 2 }),
  )
  Bun.spawnSync(["git", "add", "-A"], { cwd: root })
  Bun.spawnSync(["git", "commit", "-m", "fixture roadmap", "--no-verify"], { cwd: root })
}

function recordReview(root: string, id: string): void {
  const tree = worktreeTree(worktreePath(root, id))
  if (!tree.ok) throw new Error(tree.error)
  const written = writeReviewSection(root, id, {
    verdict: "APPROVED",
    reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
    author: { agent: "worker", model: "worker-vendor/model-a" },
    reviewed_tree: tree.tree,
    ac: [{ id: "AC1", status: "pass", evidence: "covered by the tool test" }],
    checks: [],
    at: "2026-01-01T00:00:00.000Z",
  })
  if (!written.ok) throw new Error(written.error)
}

describe("worktree tool", () => {
  it.live("starts, reports, finishes, and aborts an isolated roadmap item", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      seedRoadmap(root, [{ id: "item-1", title: "One", status: "in_review", verify: ["test -f feature.ts"] }])
      const info = yield* WorktreeTool
      const tool = yield* Tool.init(info)

      const start = yield* tool.execute({ action: "start", id: "item-1" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(start.output).toContain("Created isolated worktree")
      expect(start.output).toContain(".nocowboy/worktrees/item-1")
      const directory = String(start.metadata.directory)

      const listed = yield* tool.execute({ action: "status" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(listed.output).toContain("item-1")
      expect(listed.output).toContain("build:")

      writeFileSync(path.join(directory, "feature.ts"), "export const value = 1\n")
      recordReview(root, "item-1")
      const finish = yield* tool.execute({ action: "finish", id: "item-1" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(finish.output).toContain("Merged")
      // Every git step and its output are streamed into the tool metadata; the
      // TUI renders this while the merge is running instead of a frozen row.
      expect(String(finish.metadata.progress)).toContain("→")
      expect(finish.metadata.buildId).toBeTruthy()
      expect(String(finish.metadata.logPath)).toContain("worktree-item-1")
      expect(readFileSync(path.join(root, "feature.ts"), "utf-8")).toBe("export const value = 1\n")
      expect(existsSync(directory)).toBe(false)

      const second = yield* tool.execute({ action: "start", id: "item-2" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(second.output).toContain("Created isolated worktree")
      // The slot pool claimed the item when it was started. Abandoning the work
      // must free that slot: a claim that outlives its worktree holds capacity
      // forever and the pool reports work in flight that does not exist.
      const now = new Date().toISOString()
      writeSlotPool(root, {
        ...emptySlotPool(2, now),
        claims: [{ id: "item-2", claimedAt: now }],
      })
      const aborted = yield* tool.execute({ action: "abort", id: "item-2" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(aborted.output).toContain("Discarded")
      expect(existsSync(String(second.metadata.directory))).toBe(false)
      expect(readSlotPool(root)?.claims).toEqual([])
      expect(readSlotPool(root)?.releases[0]).toMatchObject({ id: "item-2", outcome: "abandoned" })
    }),
  )

  it.live("blocks start only when merged work has no startable successor", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      const previous = process.env.NOCOWBOY_GOALS_DIR
      const goals = mkdtempSync(path.join(os.tmpdir(), "ncb-goals-"))
      process.env.NOCOWBOY_GOALS_DIR = goals
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previous === undefined) delete process.env.NOCOWBOY_GOALS_DIR
          else process.env.NOCOWBOY_GOALS_DIR = previous
          rmSync(goals, { recursive: true, force: true })
        }),
      )
      mkdirSync(path.join(root, "docs"), { recursive: true })
      writeFileSync(
        path.join(root, "docs", "roadmap.json"),
        JSON.stringify({ features: [{ id: "a", status: "merged" }] }),
      )
      const session = "worktree-barrier"
      GoalService.set(session, "roadmap", 0, true, true)

      const info = yield* WorktreeTool
      const tool = yield* Tool.init(info)

      // Merged work with nothing left to start: the audit must run first.
      const blocked = yield* tool.execute({ action: "start", id: "item-a" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(blocked.metadata.ok).toBe(false)
      expect(blocked.output).toContain("roadmap-wide audit")

      // The pre-flight audit runs once, then the run proceeds: a startable
      // successor is dispatched (the next audit waits until the end).
      GoalService.setAudit(session, { done: 0, head: "abc", ok: true })
      writeFileSync(
        path.join(root, "docs", "roadmap.json"),
        JSON.stringify({ features: [{ id: "a", status: "merged" }, { id: "b", status: "planned" }] }),
      )
      const allowed = yield* tool.execute({ action: "start", id: "item-b" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(allowed.metadata.ok).toBe(true)
      expect(allowed.output).toContain("Created isolated worktree")
    }),
  )

  it.live("runs completion-audit inside finish when the merge drains the roadmap", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      const previous = process.env.NOCOWBOY_GOALS_DIR
      const goals = mkdtempSync(path.join(os.tmpdir(), "ncb-goals-"))
      process.env.NOCOWBOY_GOALS_DIR = goals
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previous === undefined) delete process.env.NOCOWBOY_GOALS_DIR
          else process.env.NOCOWBOY_GOALS_DIR = previous
          rmSync(goals, { recursive: true, force: true })
        }),
      )

      mkdirSync(path.join(root, "docs"), { recursive: true })
      // Mirror a real project: the worktree/session state lives under
      // .nocowboy, which is git-excluded.
      writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
      writeFileSync(
        path.join(root, "docs", "roadmap.json"),
        JSON.stringify({
          versions: [],
          features: [{ id: "item-1", title: "One", status: "planned", verify: ["true"] }],
          status_model: 2,
        }),
      )
      mkdirSync(path.join(root, "scripts"), { recursive: true })
      writeFileSync(path.join(root, "scripts", "verify-roadmap.ts"), "process.exit(0)\n")
      Bun.spawnSync(["git", "add", "-A"], { cwd: root })
      Bun.spawnSync(["git", "commit", "-m", "fixture", "--no-verify"], { cwd: root })

      const session = "wt-audit-cycle"
      GoalService.set(session, "roadmap", 0, true, true)
      const info = yield* WorktreeTool
      const tool = yield* Tool.init(info)

      const started = yield* tool.execute({ action: "start", id: "item-1" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(started.metadata.ok).toBe(true)
      const directory = String(started.metadata.directory)
      writeFileSync(path.join(directory, "feature.ts"), "export const value = 1\n")

      const reviewed = yield* tool.execute({ action: "review", id: "item-1" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(reviewed.metadata.ok).toBe(true)
      // The merge gate demands the reviewer's structured verdict, not just in_review.
      recordReview(root, "item-1")

      const finished = yield* tool.execute({ action: "finish", id: "item-1" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      // The merge drained the run: finish must have run completion-audit itself and
      // reported its verdict, not left an "audit pending" the conductor chases.
      expect(finished.output).toContain("COMPLETION AUDIT ran now")
      expect(finished.output).toContain("COMPLETION AUDIT PASSED")
      expect(GoalService.get(session)?.audit?.ok).toBe(true)
      const roadmap = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
      expect(roadmap.features).toEqual([])
      GoalService.clear(session)
    }),
  )

  it.live("streams live progress into the tool metadata while finish runs", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      seedRoadmap(root, [
        { id: "item-1", title: "One", status: "in_review", verify: ["echo stream-tick; sleep 0.3"] },
      ])
      const info = yield* WorktreeTool
      const tool = yield* Tool.init(info)
      const started = yield* tool.execute({ action: "start", id: "item-1" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      writeFileSync(path.join(String(started.metadata.directory), "feature.ts"), "export const value = 1\n")
      recordReview(root, "item-1")

      const updates: string[] = []
      let finished = false
      const session = "worktree-stream"
      const streaming = {
        ...(toolCtx(session) as unknown as Record<string, unknown>),
        metadata: (val: { metadata?: { output?: string } }) =>
          Effect.sync(() => {
            if (!finished && val.metadata?.output) updates.push(val.metadata.output)
          }),
      } as never
      const result = yield* tool.execute(
        { action: "finish", id: "item-1" },
        streaming,
      ).pipe(Effect.provideService(InstanceRef, ctx(root)))
      finished = true

      expect(result.metadata.ok).toBe(true)
      expect(updates.length).toBeGreaterThan(0)
      // The verification step was pushed to the UI before the command finished:
      // that is what replaces a frozen row with a live checklist.
      expect(updates.some((text) => text.includes("Проверка: echo stream-tick"))).toBe(true)
    }),
  )

  it.live("times out a frozen verification instead of hanging the tool", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      seedRoadmap(root, [{ id: "item-1", title: "One", status: "in_review", verify: ["sleep 30"] }])
      const info = yield* WorktreeTool
      const tool = yield* Tool.init(info)
      const started = yield* tool.execute({ action: "start", id: "item-1" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      writeFileSync(path.join(String(started.metadata.directory), "feature.ts"), "export const value = 1\n")
      recordReview(root, "item-1")

      const previous = process.env.NOCOWBOY_WORKTREE_VERIFY_TIMEOUT_MS
      process.env.NOCOWBOY_WORKTREE_VERIFY_TIMEOUT_MS = "300"
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previous === undefined) delete process.env.NOCOWBOY_WORKTREE_VERIFY_TIMEOUT_MS
          else process.env.NOCOWBOY_WORKTREE_VERIFY_TIMEOUT_MS = previous
        }),
      )

      const result = yield* tool.execute(
        { action: "finish", id: "item-1" },
        toolCtx("worktree-timeout"),
      ).pipe(Effect.provideService(InstanceRef, ctx(root)))

      expect(result.metadata.ok).toBe(false)
      expect(result.metadata.timedOut).toBe(true)
      expect(result.title).toContain("Таймаут")
      expect(String(result.metadata.progress)).toContain("время ожидания")
      expect(result.metadata.worktreeKept).toBe(true)
      expect(existsSync(String(started.metadata.directory))).toBe(true)
    }),
  )

  it.live("merges a batch through the queue action", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      seedRoadmap(root, [
        { id: "item-a", title: "A", status: "in_review", verify: ["test -f a.txt"] },
        { id: "item-b", title: "B", status: "in_review", verify: ["test -f b.txt"] },
      ])
      const info = yield* WorktreeTool
      const tool = yield* Tool.init(info)

      const a = yield* tool.execute({ action: "start", id: "item-a" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      const b = yield* tool.execute({ action: "start", id: "item-b" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(a.metadata.ok).toBe(true)
      expect(b.metadata.ok).toBe(true)
      writeFileSync(path.join(String(a.metadata.directory), "a.txt"), "a\n")
      writeFileSync(path.join(String(b.metadata.directory), "b.txt"), "b\n")
      recordReview(root, "item-a")
      recordReview(root, "item-b")

      const queued = yield* tool.execute(
        { action: "queue", ids: ["item-a", "item-b"], verify: ["test -f a.txt && test -f b.txt"] },
        {} as never,
      ).pipe(Effect.provideService(InstanceRef, ctx(root)))

      expect(queued.metadata.ok).toBe(true)
      expect(queued.metadata.merged).toEqual(["item-a", "item-b"])
      expect(queued.metadata.runs).toBe(1)
      expect(queued.title).toContain("Merge queue merged 2")
      expect(existsSync(path.join(root, "a.txt"))).toBe(true)
      expect(existsSync(path.join(root, "b.txt"))).toBe(true)
      expect(existsSync(String(a.metadata.directory))).toBe(false)
      expect(existsSync(String(b.metadata.directory))).toBe(false)
    }),
  )

  it.live("reports invalid ids instead of passing them to git", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
      const info = yield* WorktreeTool
      const tool = yield* Tool.init(info)
      const result = yield* tool.execute({ action: "start", id: ".." }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(result.metadata.ok).toBe(false)
      expect(result.output).toContain("valid roadmap item id")
    }),
  )
})
