import * as Tool from "@/tool/tool"
import { Effect, Schema } from "effect"
import path from "node:path"
import { existsSync } from "node:fs"
import { InstanceState } from "@/effect/instance-state"
import { GoalService, auditPending } from "@/nocowboy/session/goal"
import { BuildIdentity } from "@/nocowboy/build-identity" // nocowboy_change - build identity / stale-state guard
import { resolveAuditCommand, run, summarize, tail } from "@/nocowboy/roadmap/audit"

export { resolveAuditCommand }

const DESCRIPTION = `Audit the whole roadmap in the trunk after a merge (audit #2).

Every isolated stage gets a cheap merge-integrity audit inside worktree finish
(audit #1). This tool is the second, expensive audit: it runs the project's full
roadmap verifier in the merged trunk, so a new item cannot silently break a
feature that was already done.

A finished stage is moved to in_review by worktree finish, never to done. The
harness runs this audit automatically once such work exists; this tool exists
for manual re-runs, status, and projects where the harness cannot resolve a
verifier command. PASS promotes every in-review item to done and archives it;
FAIL returns them to in_progress with the failure in their review trail.
A pending audit blocks starting new work; items already in flight may finish
and merge, and the next audit covers all their merges. Pass only when the
verifier exits 0.

Default command (override with command=...):
- bun run scripts/verify-roadmap.ts, when the project ships it;
- otherwise the in-tree NoCowboy roadmap verifier;
- otherwise you must pass an explicit command.`

export const Parameters = Schema.Struct({
  action: Schema.Literals(["run", "status"]).annotate({
    description: "run: execute the full roadmap verifier in the trunk. status: show the last audit and whether one is due.",
  }),
  command: Schema.optional(
    Schema.String.annotate({ description: "Verifier command to run in the trunk. Defaults to the project's roadmap verifier." }),
  ),
  timeout_ms: Schema.optional(
    Schema.Number.annotate({ description: "Timeout in milliseconds (default 30 min, max 60 min)." }),
  ),
  force: Schema.optional(
    Schema.Boolean.annotate({
      description: "Run even when an item is still in_progress. Normally refused: its verify directives would be skipped.",
    }),
  ),
})

type Params = Schema.Schema.Type<typeof Parameters>

function trunkOf(directory: string, worktree: string): string {
  // In this project model `worktree` is the primary checkout; a linked worktree
  // is only the opened directory. Audits always run on the merged trunk.
  if (worktree && worktree !== "/" && existsSync(path.join(worktree, "docs", "roadmap.json"))) return worktree
  return directory
}

export const RoadmapAuditTool = Tool.define(
  "roadmap_audit",
  Effect.gen(function* () {
    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Params, ctx: Tool.Context): Effect.Effect<Tool.ExecuteResult> =>
        Effect.gen(function* () {
          const instance = yield* InstanceState.context
          const root = trunkOf(instance.directory, instance.worktree)
          const goal = GoalService.get(ctx.sessionID)
          // A stale server must not promote anything: its audit/settle code may
          // not match the source it claims to verify (incident 2026-11-04).
          const stale = BuildIdentity.staleReason()
          if (stale && params.action === "run") {
            return {
              title: "Stale harness build",
              output: [stale, `build: ${BuildIdentity.id()}`].join("\n"),
              metadata: { ok: false, buildMismatch: true, buildId: BuildIdentity.id() },
            }
          }
          const current = summarize(root)
          if (!current.ok) {
            return {
              title: "Roadmap audit unavailable",
              output: current.error,
              metadata: { ok: false },
            }
          }
          const summary = current.summary

          if (params.action === "status") {
            const due = goal ? auditPending(goal, summary.done, summary.inReview.length) : false
            const last = goal?.audit
            return {
              title: due ? "Roadmap audit is due" : "Roadmap audit status",
              output: [
                `roadmap: ${summary.done}/${summary.total} done${summary.inReview.length ? `, in review: ${summary.inReview.join(", ")}` : ""}${summary.inProgress.length ? `, in progress: ${summary.inProgress.join(", ")}` : ""}`,
                `pending: ${due ? "yes" : "no"}${goal?.mergedSinceAudit ? ` (${goal.mergedSinceAudit} merge(s) since the last audit)` : ""}`,
                `build: ${BuildIdentity.id()}`,
                last
                  ? `last audit: ${last.ok ? "PASS" : "FAIL"} at ${new Date(last.at).toISOString()} — ${last.done} done, head ${last.head.slice(0, 12)}${last.command ? ` — ${last.command}` : ""}`
                  : "last audit: none recorded in this run",
              ].join("\n"),
              metadata: { ok: true, due, last, done: summary.done, total: summary.total, buildId: BuildIdentity.id() },
            }
          }

          if (summary.inProgress.length > 0 && !params.force) {
            return {
              title: "Roadmap audit refused",
              output: [
                `A stage is still in_progress: ${summary.inProgress.join(", ")}.`,
                "Mark it done first — otherwise its verify directives are skipped and this audit would be a false pass.",
                "Use force=true only when you deliberately want the remaining done-features audit.",
              ].join("\n"),
              metadata: { ok: false, due: true },
            }
          }

          const result = yield* Effect.promise(() =>
            run({ root, command: params.command, timeoutMs: params.timeout_ms, signal: ctx.abort }),
          )
          if (result.error) {
            return { title: "Roadmap audit unavailable", output: result.error, metadata: { ok: false } }
          }

          if (goal?.roadmap) {
            GoalService.setAudit(ctx.sessionID, {
              done: result.done,
              head: result.head,
              ok: result.ok,
              ...(result.command ? { command: result.command } : {}),
            })
          }

          const lines = [
            `Roadmap-wide audit (audit #2) — ${result.ok ? "PASS" : "FAIL"}${result.timedOut ? " (timeout)" : ""}`,
            `command: ${result.command}`,
            `root: ${root}`,
            `head: ${result.head.slice(0, 12)}`,
            `exit: ${result.exitCode} — ${(result.durationMs / 1000).toFixed(1)}s`,
            `roadmap: ${result.done}/${result.total} done`,
            `build: ${BuildIdentity.id()}`,
            ...(result.promoted.length > 0 ? [`promoted to done: ${result.promoted.join(", ")}`] : []),
            ...(result.returned.length > 0 ? [`returned to in_progress: ${result.returned.join(", ")}`] : []),
            ...(result.warnings.length > 0 ? ["warnings:", ...result.warnings.map((item) => `  ${item}`)] : []),
            "",
            "--- last output ---",
            tail(result.output, result.ok ? 20 : 80),
          ]
          if (!result.ok) {
            lines.push(
              "",
              "The audit FAILED. Reviewed items were returned to in_progress; fix the trunk and audit again.",
              "Do not mark anything done yourself, do not start the next item, and do not merge another branch.",
              "Fix the trunk (or the regressed feature), then run roadmap_audit again.",
            )
          } else if (params.force && summary.inProgress.length > 0) {
            lines.push(
              "",
              `FORCED: ${summary.inProgress.join(", ")} was still in_progress, so its own verify directives were not part of this audit.`,
            )
          }

          return {
            title: result.ok ? "Roadmap audit passed" : "Roadmap audit failed",
            output: lines.join("\n"),
            metadata: {
              ok: result.ok,
              command: result.command,
              head: result.head,
              exitCode: result.exitCode,
              timedOut: result.timedOut,
              durationMs: result.durationMs,
              done: result.done,
              total: result.total,
              buildId: BuildIdentity.id(),
            },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
