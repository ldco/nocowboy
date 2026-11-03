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
import * as Tool from "../../src/tool/tool"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    CrossSpawnSpawner.defaultLayer,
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

describe("worktree tool", () => {
  it.live("starts, reports, finishes, and aborts an isolated roadmap item", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped({ git: true })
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

      writeFileSync(path.join(directory, "feature.ts"), "export const value = 1\n")
      const finish = yield* tool.execute({ action: "finish", id: "item-1" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(finish.output).toContain("Merged")
      expect(readFileSync(path.join(root, "feature.ts"), "utf-8")).toBe("export const value = 1\n")
      expect(existsSync(directory)).toBe(false)

      const second = yield* tool.execute({ action: "start", id: "item-2" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(second.output).toContain("Created isolated worktree")
      const aborted = yield* tool.execute({ action: "abort", id: "item-2" }, {} as never).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(aborted.output).toContain("Discarded")
      expect(existsSync(String(second.metadata.directory))).toBe(false)
    }),
  )

  it.live("blocks start until the post-merge roadmap audit passes", () =>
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
        JSON.stringify({ features: [{ id: "a", status: "done" }] }),
      )
      const session = "worktree-barrier"
      GoalService.set(session, "roadmap", 0, true, true)
      GoalService.ensureAuditBase(session, 1)
      GoalService.markMerged(session)

      const info = yield* WorktreeTool
      const tool = yield* Tool.init(info)
      const blocked = yield* tool.execute({ action: "start", id: "item-a" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(blocked.metadata.ok).toBe(false)
      expect(blocked.output).toContain("roadmap-wide audit")

      GoalService.setAudit(session, { done: 1, head: "abc", ok: true })
      const allowed = yield* tool.execute({ action: "start", id: "item-a" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(allowed.metadata.ok).toBe(true)
      expect(allowed.output).toContain("Created isolated worktree")
      // A second item is already in flight before the first merge.
      const allowedB = yield* tool.execute({ action: "start", id: "item-b" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(allowedB.metadata.ok).toBe(true)

      const directory = String(allowed.metadata.directory)
      writeFileSync(path.join(directory, "feature-a.ts"), "export const a = 1\n")
      writeFileSync(path.join(String(allowedB.metadata.directory), "feature-b.ts"), "export const b = 1\n")
      const merged = yield* tool.execute({ action: "finish", id: "item-a" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(merged.metadata.ok).toBe(true)
      expect(merged.output).toContain("merge audit: PASS")
      expect(GoalService.get(session)?.mergedSinceAudit).toBe(1)

      // New work is blocked while the audit is pending...
      const blockedAgain = yield* tool.execute({ action: "start", id: "item-c" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(blockedAgain.metadata.ok).toBe(false)
      expect(blockedAgain.output).toContain("roadmap-wide audit")

      // ...but an item already in flight may finish and merge; the next audit
      // covers both merges. Blocking finish here would deadlock parallel runs.
      const mergedB = yield* tool.execute({ action: "finish", id: "item-b" }, toolCtx(session)).pipe(
        Effect.provideService(InstanceRef, ctx(root)),
      )
      expect(mergedB.metadata.ok).toBe(true)
      expect(mergedB.output).toContain("merge audit: PASS")
      expect(GoalService.get(session)?.mergedSinceAudit).toBe(2)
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
