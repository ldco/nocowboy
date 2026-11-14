import * as Tool from "@/tool/tool"
import { Duration, Effect, Fiber, Schema } from "effect"
import path from "node:path"
import { existsSync } from "node:fs"
import { InstanceState } from "@/effect/instance-state"
import { GoalService, auditPending, nextInterruptedStreak } from "@/nocowboy/session/goal"
import { BuildIdentity } from "@/nocowboy/build-identity" // nocowboy_change - build identity / stale-state guard
import {
  auditAttemptFrom,
  describeSkippedDirectives,
  escalateStuckAudit,
  formatResult,
  head,
  readAuditMetrics,
  readRoadmapFile,
  resolveAuditCommand,
  run,
  summarize,
} from "@/nocowboy/roadmap/audit"
import {
  effectiveLast,
  escalationNeeded,
  latestAttempt,
  readAuditAttempts,
  recordAuditAttempt,
  type AuditAttempt,
  type AuditState,
} from "@/nocowboy/roadmap/audit-attempts"
import { resolveAuditMode } from "@/nocowboy/roadmap/audit-scope"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { recordAuditOutcome } from "@/nocowboy/roadmap/metrics"
import { formatResumeState, resumeState } from "@/nocowboy/roadmap/resume-state"

export { resolveAuditCommand }

const DESCRIPTION = `Completion audit: verify the whole roadmap in the trunk after a merge.

Every isolated stage gets a cheap merge-integrity audit inside worktree finish
(merge-gate). This tool is the second, expensive audit: it runs the project's full
roadmap verifier in the merged trunk, so a new item cannot silently break a
feature that was already done.

A finished stage is moved to merged by worktree finish, never to done. The
audit is part of the cycle, not a step the conductor schedules: when a finish
merge drains the run, that same finish call runs this audit and returns its
verdict; the harness also runs it at the turn boundary and in the pre-flight of
a new run. This tool exists for status, for a retry the cycle could not run,
and for projects where no verifier command can be resolved. PASS promotes every
merged item to done and archives it; FAIL returns them to in_progress with the
failure in their review trail.
A pending audit blocks starting new work; items already in flight may finish
and merge, and the next audit covers all their merges. Pass only when the
verifier exits 0.

The mode is resolved from the plan, not from this call alone: while any item is
still startable the run is the SCOPED boundary check (merged-since-last plus
one-hop dependents), whose PASS is an early signal and never promotes. Only when
the run has drained (nothing startable) does the default run become the
COMPLETION audit, which verifies every merged row and promotes the passing ones
to done. It never sweeps the finished archive, so finishing a run costs the size
of the work in flight instead of the whole plan.

scope="completion" and scope="full" are refused while startable work remains
unless force=true: a manual call must not promote merged rows mid-plan (that is
how 37 rows left "Awaiting completion audit" while 87 items were startable).
scope="full" is the explicit whole-roadmap sweep (--all): every done and merged
feature, active plan and archive. Ask for it deliberately (a release audit) —
it is minutes of work, and it is the only mode that re-checks the finished
archive.

Default command (override with command=...), used by scope="full" only:
- bun run scripts/verify-roadmap.ts --all, when the project ships it (the full
  active + implemented audit; the no-flag run checks the active plan only);
- otherwise the in-tree NoCowboy roadmap verifier;
- otherwise you must pass an explicit command.`

const Parameters = Schema.Struct({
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
      description:
        "Deliberate override: run even when an item is still in_progress (its verify directives would be skipped) and run a promoting scope while startable work remains. A normal run refuses both.",
    }),
  ),
  scope: Schema.optional(
    Schema.Literals(["full", "scoped", "completion"]).annotate({
      description:
        "default: resolved from the plan — scoped (dependency boundary, never promotes) while any item is actionable, completion (verify every merged row and promote the passing ones) only when the run has drained. Explicit completion/full are refused while work is startable unless force=true. full: the explicit whole-roadmap sweep (--all) over the active plan and the finished archive.",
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

export const CompletionAuditTool = Tool.define(
  "completion_audit",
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
              title: "Completion audit unavailable",
              output: current.error,
              metadata: { ok: false },
            }
          }
          const summary = current.summary

          if (params.action === "status") {
            const due = goal ? auditPending(goal, summary) : false
            const last = goal?.audit
            const metrics = readAuditMetrics(root)
            return {
              title: due ? "Completion audit is due" : "Completion audit status",
              output: [
                // First line: where the previous process stopped. A status
                // check is also a resume read, and it must not require a scan.
                formatResumeState(resumeState(root)),
                `roadmap: ${summary.done}/${summary.total} done${summary.inReview.length ? `, in review: ${summary.inReview.join(", ")}` : ""}${summary.merged.length ? `, merged: ${summary.merged.join(", ")}` : ""}${summary.inProgress.length ? `, in progress: ${summary.inProgress.join(", ")}` : ""}`,
                `pending: ${due ? "yes" : "no"}${goal?.mergedSinceAudit ? ` (${goal.mergedSinceAudit} merge(s) since the last audit)` : ""}`,
                `build: ${BuildIdentity.id()}`,
                last
                  ? `last audit: ${last.mode === "scoped" ? "SCOPED " : ""}${last.interrupted ? `INTERRUPTED${last.interruptedStreak ? ` #${last.interruptedStreak}` : ""}${last.interruptedReason ? ` (${last.interruptedReason})` : ""}` : last.ok ? "PASS" : "FAIL"} at ${new Date(last.at).toISOString()} — ${last.done} done, head ${last.head.slice(0, 12)}${last.command ? ` — ${last.command}` : ""}${last.scope ? ` — scope ${last.scope.features.length} feature(s)` : ""}`
                  : "last audit: none recorded in this run",
                // The durable record is what a resumed run inherits; naming it
                // here is how a human sees the spin instead of rereading logs.
                ...formatAttemptLine(readAuditAttempts(root)),
                ...(metrics
                  ? [`audit runs recorded: ${metrics.runs} (full ${metrics.fullRuns}, scoped ${metrics.scopedRuns}, completion ${metrics.completionRuns})`]
                  : []),
              ].join("\n"),
              metadata: {
                ok: true,
                due,
                last,
                done: summary.done,
                total: summary.total,
                ...(metrics ? { metrics } : {}),
                buildId: BuildIdentity.id(),
              },
            }
          }

          if ((summary.inProgress.length > 0 || summary.inReview.length > 0) && !params.force) {
            const roadmapFeatures = readRoadmapFile(root).json
            const skipped = describeSkippedDirectives(
              (roadmapFeatures as { features?: unknown } | undefined)?.features,
              [...summary.inProgress, ...summary.inReview],
            )
            return {
              title: "Completion audit refused",
              output: [
                `Still in flight — in_progress: ${summary.inProgress.join(", ") || "none"}; in_review: ${summary.inReview.join(", ") || "none"}.`,
                "Finish and merge it first — otherwise its verify directives are skipped and this audit would be a false pass.",
                "Use force=true only when you deliberately want the remaining done-features audit.",
                ...(skipped.length > 0 ? ["", "Directives this audit would NOT run:", ...skipped] : []),
              ].join("\n"),
              metadata: { ok: false, due: true },
            }
          }

          // The drain gate: the canon fixes the promotion moment ("when the
          // roadmap run has drained"), and every entry point enforces it through
          // one resolver. A manual call used to promote 37 merged rows while 87
          // items were startable (PM4, 2026-11-14).
          const decision = resolveAuditMode({
            requested: params.scope,
            force: params.force === true,
            actionable: summary.actionable,
          })
          if (!decision.ok) {
            return {
              title: "Completion audit refused",
              output: [
                decision.reason,
                `roadmap: ${summary.done}/${summary.total} done, startable: ${summary.actionable.length}, merged: ${summary.merged.length}`,
              ].join("\n"),
              metadata: { ok: false, refused: true, startable: decision.startable },
            }
          }
          // Three interruptions at one state made no progress: re-running the
          // same audit unchanged is the spin itself. `force` is the deliberate
          // override, the same flag the in-progress refusal uses.
          const guardMode = decision.mode
          const guardHead = head(root)
          const guardState: AuditState = { head: guardHead, done: summary.done, mode: guardMode }
          const guardLast = effectiveLast({
            root,
            goalLast: goal?.audit,
            head: guardHead,
            done: summary.done,
            mode: guardMode,
          })
          if (
            goal?.roadmap &&
            !params.force &&
            guardLast?.interrupted === true &&
            (guardLast.interruptedStreak ?? 1) >= 3
          ) {
            if (escalationNeeded({ recorded: latestAttempt(readAuditAttempts(root), guardState), last: guardLast })) {
              escalateStuckAudit(root, ctx.sessionID, guardState, guardLast)
            }
            return {
              title: "Completion audit stuck",
              output: [
                Autopilot.auditInstruction({ pending: true, merged: goal.mergedSinceAudit, last: guardLast, manual: true }),
                "",
                "Refusing to re-run the identical audit. Use force=true only after changing the cause or the limits.",
              ].join("\n"),
              metadata: { ok: false, stuck: true, attempt: guardLast },
            }
          }

          // A whole-roadmap audit can run for many minutes. Stream its output
          // into the tool part on a slow tick, so the chat row shows the actual
          // verifier working instead of a silent spinner that reads as a hang.
          let live = `▶ completion audit\n`
          const startedAt = Date.now()
          const MAX_LIVE = 16_000
          const flush = Effect.gen(function* () {
            while (true) {
              yield* Effect.sleep(Duration.millis(500))
              yield* ctx.metadata({
                metadata: {
                  progress: live,
                  elapsedMs: Date.now() - startedAt,
                  phase: "audit",
                },
              })
            }
          })
          const flushFiber = yield* Effect.forkChild(flush)
          const metricsRun = Autopilot.metricsRunId(goal)
          const result = yield* Effect.promise(() =>
            run({
              root,
              command: params.command,
              mode: decision.mode,
              timeoutMs: params.timeout_ms,
              signal: ctx.abort,
              ...(metricsRun ? { run: metricsRun } : {}),
              onProgress: (chunk) => {
                live += chunk
                if (live.length > MAX_LIVE) live = live.slice(-MAX_LIVE)
              },
            }),
          ).pipe(Effect.ensuring(Fiber.interrupt(flushFiber)))
          if (result.error) {
            return { title: "Completion audit unavailable", output: result.error, metadata: { ok: false } }
          }

          if (goal?.roadmap) {
            const ranMode = result.mode ?? decision.mode
            const lastForState = effectiveLast({
              root,
              goalLast: goal.audit,
              head: result.head,
              done: result.done,
              mode: ranMode,
            })
            const interruptedStreak = nextInterruptedStreak({
              last: lastForState,
              head: result.head,
              done: result.done,
              mode: ranMode,
              interrupted: result.interrupted === true,
            })
            GoalService.setAudit(ctx.sessionID, {
              done: result.done,
              head: result.head,
              ok: result.ok,
              ...(result.command ? { command: result.command } : {}),
              ...(result.interrupted ? { interrupted: true } : {}),
              ...(result.interruptedReason ? { interruptedReason: result.interruptedReason } : {}),
              interruptedStreak,
              ...(result.partial ? { partial: true } : {}),
              mode: ranMode,
              ...(result.scope ? { scope: result.scope } : {}),
            })
            recordAuditAttempt(root, auditAttemptFrom(result, ranMode, interruptedStreak))
          }
          recordAuditOutcome({
            root,
            run: Autopilot.metricsRunId(goal),
            // Only the items this audit moved: an interrupted wave must not
            // record a failure for rows it never verified.
            items: [...result.promoted, ...result.returned],
            ok: result.ok,
            ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
          })

          return {
            title: result.ok ? "Completion audit passed" : "Completion audit failed",
            output: [
              ...(decision.note ? [decision.note, ""] : []),
              // The audit is a resume: print the stop state before the verdict,
              // so a resumed run never has to rediscover it from the verdict.
              formatResumeState(resumeState(root)),
              "",
              formatResult(result, {
                root,
                build: BuildIdentity.id(),
                ...(params.force && summary.inProgress.length > 0
                  ? {
                      forced: summary.inProgress,
                      forcedSkipped: describeSkippedDirectives(
                        (readRoadmapFile(root).json as { features?: unknown } | undefined)?.features,
                        summary.inProgress,
                      ),
                    }
                  : {}),
              }),
            ].join("\n"),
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

/**
 * The durable attempt line: what a resumed run inherits. It is shown in status
 * so a stuck audit is visible as "tried three times, promoted nothing", not as
 * an unexplained fifteen-minute wait.
 */
function formatAttemptLine(attempts: readonly AuditAttempt[]): string[] {
  const attempt = attempts.at(-1)
  if (!attempt) return []
  const verdict = attempt.interrupted
    ? `interrupted #${attempt.interruptedStreak ?? 1}`
    : attempt.ok
      ? "PASS"
      : "FAIL"
  const promoted =
    attempt.scopeSize !== undefined ? `${attempt.promoted ?? 0}/${attempt.scopeSize} promoted` : undefined
  return [
    `last attempt (project): ${verdict} at head ${attempt.head.slice(0, 12)}, done ${attempt.done}${attempt.mode ? `, mode ${attempt.mode}` : ""}${promoted ? `, ${promoted}` : ""}${attempt.interruptedReason ? ` — ${attempt.interruptedReason}` : ""}`,
    ...(attempt.escalated ? ["P1 escalation already recorded for this state."] : []),
  ]
}
