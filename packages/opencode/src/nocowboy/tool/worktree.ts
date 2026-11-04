import * as Tool from "@/tool/tool"
import { LSP } from "@/lsp/lsp"
import { Effect, Schema } from "effect"
import path from "node:path"
import { existsSync } from "node:fs"
import { readRoadmapMerged } from "@/nocowboy/roadmap/archive"
import { InstanceState } from "@/effect/instance-state"
import { GoalService, auditPending } from "@/nocowboy/session/goal"
import { Autopilot } from "@/nocowboy/session/autopilot"
import {
  abort,
  finish,
  normalizeID,
  start,
  status,
  type TaskWorktreeInfo,
} from "@/nocowboy/roadmap/task-worktree"

const DESCRIPTION = `Manage an isolated git worktree for one roadmap item.

The roadmap conductor must not implement several items in the human's working
tree: a half-finished stage leaks into the next one, and abandoning a stage
would destroy the user's own uncommitted work. This tool gives each item its own
branch (\`task/<id>\`) and directory (\`.nocowboy/worktrees/<id>\`).

Protocol:
1. start  — create the worktree (idempotent; re-attaches after a crash).
2. Pass the returned directory to the worker AND the reviewer:
   task(subagent_type: "worker", directory: "<dir>", ...)
3. finish — optionally run verification commands in the worktree, commit the
   work, commit roadmap metadata in the trunk, rebase onto the trunk's current
   HEAD, fast-forward merge, move the item to in_review, remove the worktree and
   branch. Call it only after the reviewer passed. The item becomes done only
   when audit #2 passes — never mark it done yourself.
4. abort  — discard the worktree and branch (blocked/abandoned item).

A finish never forces a merge: a conflict is reported with the conflicted files
and leaves the worktree intact so it can be resolved and finished again.`

export const Parameters = Schema.Struct({
  action: Schema.Literals(["start", "status", "finish", "abort"]).annotate({
    description: "start: create/attach the worktree. status: list task worktrees. finish: merge and clean up. abort: discard.",
  }),
  id: Schema.optional(
    Schema.String.annotate({ description: "Roadmap item id (start/finish/abort). Used as the branch and directory name." }),
  ),
  base: Schema.optional(
    Schema.String.annotate({ description: "Branch to base a new worktree on. Defaults to the trunk's current branch." }),
  ),
  message: Schema.optional(
    Schema.String.annotate({ description: "Commit message for the worktree's pending work on finish." }),
  ),
  verify: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description:
        "Commands to run in the worktree before merging (e.g. ['bun run typecheck']). A failure aborts the finish and leaves the worktree intact.",
    }),
  ),
})

type Params = Schema.Schema.Type<typeof Parameters>

function requireID(params: Params): string | undefined {
  const id = params.id ? normalizeID(params.id) : undefined
  return id
}

function roadmapRoot(directory: string, worktree: string): string {
  if (worktree && worktree !== "/" && existsSync(path.join(worktree, "docs", "roadmap.json"))) return worktree
  return directory
}

/**
 * The hard gate between stages: a merge that has not passed the whole-roadmap
 * audit blocks starting or merging the next item. Aborting is never blocked.
 */
function auditBlock(directory: string, worktree: string, sessionID: string): string | undefined {
  const goal = GoalService.get(sessionID)
  if (!goal?.roadmap) return undefined
  const root = roadmapRoot(directory, worktree)
  // The ledger is active + finished: archiving done features must not make the
  // audit look complete before it ran.
  const roadmap = readRoadmapMerged(root)
  if (!roadmap.data) return undefined
  const summary = Autopilot.roadmapSummaryFrom(roadmap.data)
  // In-review work is pending audit too: it is the exact reason the audit is due.
  if (!auditPending(goal, summary.done, summary.inReview.length)) return undefined
  return [
    "A previous merge has not passed the roadmap-wide audit (audit #2).",
    'Run roadmap_audit(action="run") in the trunk first. Do not start new worktrees until it passes; items already in flight may finish and merge.',
    goal.audit && !goal.audit.ok ? "The last recorded audit failed." : "",
  ]
    .filter(Boolean)
    .join("\n")
}

function renderStart(info: TaskWorktreeInfo, created: boolean): string {
  return [
    `${created ? "Created" : "Re-attached"} isolated worktree for "${info.id}".`,
    `directory: ${info.directory}`,
    `branch: ${info.branch}`,
    ...(info.base ? [`base: ${info.base}`] : []),
    "",
    `Run the worker and the reviewer with directory="${info.directory}".`,
    `After the reviewer passes, call worktree(action="finish", id="${info.id}").`,
  ].join("\n")
}

export const WorktreeTool = Tool.define(
  "worktree",
  Effect.gen(function* () {
    const lsp = yield* LSP.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Params, _ctx: Tool.Context): Effect.Effect<Tool.ExecuteResult> =>
        Effect.gen(function* () {
          const ctx = yield* InstanceState.context

          // A pending audit blocks *starting* new work. Items already in
          // flight may still finish and merge: with parallel workers, blocking
          // finish would deadlock the roadmap (their code is needed for the
          // audit to pass). The next audit then covers every merge since the
          // last passing one.
          if (params.action === "start") {
            const blocked = auditBlock(ctx.directory, ctx.worktree, _ctx.sessionID)
            if (blocked) {
              return { title: "Roadmap audit required", output: blocked, metadata: { ok: false, auditPending: true } }
            }
          }

          if (params.action === "status") {
            const result = status({ root: ctx.directory })
            if (!result.ok) {
              return { title: "Worktree status failed", output: result.error, metadata: { ok: false } }
            }
            if (result.items.length === 0) {
              return { title: "No task worktrees", output: "No isolated task worktrees are active.", metadata: { ok: true, items: [] } }
            }
            return {
              title: `${result.items.length} task worktree(s)`,
              output: result.items
                .map((item) => `${item.id}\n  directory: ${item.directory}\n  branch: ${item.branch}${item.base ? `\n  base: ${item.base}` : ""}`)
                .join("\n\n"),
              metadata: { ok: true, items: result.items },
            }
          }

          const id = requireID(params)
          if (!id) {
            return {
              title: "Worktree failed",
              output: `A valid roadmap item id is required for action="${params.action}".`,
              metadata: { ok: false },
            }
          }

          if (params.action === "start") {
            const result = start({ root: ctx.directory, id, base: params.base })
            if (!result.ok) {
              return { title: "Worktree start failed", output: result.error, metadata: { ok: false } }
            }
            return {
              title: result.created ? "Worktree created" : "Worktree re-attached",
              output: renderStart(result.info, result.created),
              metadata: { ok: true, created: result.created, ...result.info },
            }
          }

          if (params.action === "abort") {
            const result = abort({ root: ctx.directory, id })
            if (!result.ok) {
              return { title: "Worktree abort failed", output: result.error, metadata: { ok: false } }
            }
            // The directory is gone: an LSP attached to it can never serve a
            // useful request again and would only consume RAM until restart.
            yield* lsp.stopWithin(result.info.directory)
            return {
              title: "Worktree aborted",
              output: [`Discarded the worktree and branch for "${id}".`, ...result.warnings].join("\n"),
              metadata: { ok: true, ...result.info },
            }
          }

          const result = finish({ root: ctx.directory, id, message: params.message, verify: params.verify ? [...params.verify] : undefined })
          if (!result.ok) {
            return {
              title: "Worktree finish failed",
              output: result.error,
              metadata: {
                ok: false,
                conflicts: result.conflicts ?? [],
                ...(result.audit ? { audit: result.audit } : {}),
                ...(result.merged ? { merged: true } : {}),
                ...(result.rolledBack ? { rolledBack: true } : {}),
              },
            }
          }
          // Same cleanup on the success path: `finish` removes the directory.
          yield* lsp.stopWithin(result.info.directory)
          GoalService.markMerged(_ctx.sessionID)
          return {
            title: "Worktree merged",
            output: [
              `Merged "${id}" into the trunk${result.sha ? ` at ${result.sha.slice(0, 12)}` : ""}.`,
              `branch: ${result.info.branch}`,
              result.committed ? "committed: yes" : "committed: no (worktree was already committed)",
              `merge audit: ${result.audit.ok ? "PASS" : "FAIL"} (${result.audit.checks.length} checks)`,
              ...(result.warnings.length ? ["", "warnings:", ...result.warnings.map((item) => `  ${item}`)] : []),
              "",
              `The worktree and branch were removed. "${id}" is now in_review — NOT completed.`,
              'Do NOT mark it done. Run roadmap_audit(action="run"): a passing audit promotes it to done; a failing one returns it to in_progress with the failure recorded.',
            ].join("\n"),
            metadata: { ok: true, sha: result.sha, committed: result.committed, audit: result.audit, ...result.info },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
