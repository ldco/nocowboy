/**
 * Auto is the dispatcher, not an implementer: it never writes files through
 * edit/write/apply_patch/search_replace. The permission engine maps all of
 * those tools onto the single `edit` key, so a clean `edit: { "*": "deny" }`
 * is the policy — with no /tmp exception.
 *
 * Temporary files (admin scripts, commit messages) go through `bash` heredoc,
 * which is the separate `bash` permission, not `edit`.
 *
 * The edit tools do NOT ask with an absolute path — they ask with
 * `path.relative(instance.worktree, filePath)` (see tool/edit.ts, tool/write.ts,
 * tool/apply_patch.ts, tool/search_replace.ts). These tests reproduce exactly
 * that shape, so they catch the real runtime behaviour, and they also check the
 * absolute form for callers that evaluate it directly.
 */
import { expect } from "bun:test"
import path from "node:path"
import { Effect } from "effect"
import { Agent } from "../../src/agent/agent"
import { InstanceState } from "../../src/effect/instance-state"
import { Permission } from "../../src/permission"
import { testEffect } from "../lib/effect"

const it = testEffect(Agent.defaultLayer)

it.instance(
  "auto cannot edit a workspace file (relative path, as the tools ask)",
  () =>
    Effect.gen(function* () {
      const svc = yield* Agent.Service
      const auto = yield* svc.get("auto")
      expect(auto).toBeDefined()

      const ctx = yield* InstanceState.context
      const filePath = path.join(ctx.worktree, "packages/opencode/src/foo.ts")
      const pattern = path.relative(ctx.worktree, filePath)

      expect(pattern.startsWith("..")).toBe(false)
      expect(Permission.evaluate("edit", pattern, auto!.permission).action).toBe("deny")
    }),
  { git: true },
)

it.instance(
  "auto cannot write /tmp through edit — absolute form is denied",
  () =>
    Effect.gen(function* () {
      const svc = yield* Agent.Service
      const auto = yield* svc.get("auto")
      expect(auto).toBeDefined()

      expect(Permission.evaluate("edit", "/tmp/nocowboy/x.ts", auto!.permission).action).toBe("deny")
      expect(Permission.evaluate("edit", "/tmp/x.ts", auto!.permission).action).toBe("deny")
    }),
  { git: true },
)

it.instance(
  "auto cannot write /tmp through edit — relative form (the tools' real input) is denied",
  () =>
    Effect.gen(function* () {
      const svc = yield* Agent.Service
      const auto = yield* svc.get("auto")
      expect(auto).toBeDefined()

      const ctx = yield* InstanceState.context
      const filePath = "/tmp/nocowboy/x.ts"
      const pattern = path.relative(ctx.worktree, filePath)

      // This is the exact string the edit tool would evaluate, e.g.
      // "../nocowboy/x.ts" (test worktree) or "../../../tmp/nocowboy/x.ts".
      expect(pattern.startsWith("..")).toBe(true)
      expect(Permission.evaluate("edit", pattern, auto!.permission).action).toBe("deny")
    }),
  { git: true },
)
