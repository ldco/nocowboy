import * as Tool from "@/tool/tool"
import { LSP } from "@/lsp/lsp"
import { Effect, Fiber, Queue, Stream, Schema } from "effect"
import path from "node:path"
import { existsSync } from "node:fs"
import { readRoadmapMerged } from "@/nocowboy/roadmap/archive"
import { formatResumeState, resumeState } from "@/nocowboy/roadmap/resume-state"
import { renderInteractionSurface } from "@/nocowboy/roadmap/touch-map"
import * as MultiRunner from "@/nocowboy/roadmap/multi-runner"
import { InstanceState } from "@/effect/instance-state"
import { GoalService, auditPending } from "@/nocowboy/session/goal"
import * as RoadmapAudit from "@/nocowboy/roadmap/audit"
import { BuildIdentity } from "@/nocowboy/build-identity" // nocowboy_change - build identity / stale-state guard
import { Autopilot } from "@/nocowboy/session/autopilot"
import { createFileMetricsSink } from "@/nocowboy/roadmap/metrics"
import { configureGovernor } from "@/nocowboy/governor/runtime"
import { renderGovernorStatus } from "@/nocowboy/governor/status"
import { Config } from "@/config/config"
import { createProjectBatchReviewGate } from "@/nocowboy/audit/batch-review/wiring"
import { releaseClaim } from "@/nocowboy/roadmap/slot-pool"
import { renderBatchReviewVerdict } from "@/nocowboy/audit/batch-review"
import { semanticSettingsFromConfig } from "@/nocowboy/audit/semantic/live"
import { roadmapMetadataFromConfig } from "@/nocowboy/roadmap/metadata"
import { Global } from "@nocowboy/core/global"
import type { WorktreeProgress, WorktreeRunOptions } from "@/nocowboy/roadmap/worktree-runner"
import type { SandboxConfig, SandboxModeInput } from "@/nocowboy/sandbox/policy"
import type { SandboxRecord } from "@/nocowboy/sandbox/store"
import {
  abort,
  approve,
  finish,
  finishQueue,
  normalizeID,
  review,
  start,
  status,
  worktreePath,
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
   Before the reviewer runs, call review to record the reviewer stage
   (in_review) in the roadmap.
3. approve — fallback only. The reviewer records PASS with review_verdict,
   which enqueues and merges the item inside that same tool call; the harness,
   not the conductor, owns that transition. approve exists for a verdict
   recorded before auto-merge or a retry after a reported failure. The reviewer's
   verdict is the artifact, not prose in a chat message.
4. finish — manual recovery only. Optionally run verification commands in the
   worktree, commit the work, commit roadmap metadata in the trunk, rebase onto
   the trunk's current HEAD, fast-forward merge and move the item to merged,
   then remove the worktree and branch. It refuses an item that is not
   in_review or approved. The item becomes done only when completion-audit passes —
   never mark it done yourself.
5. abort  — discard the worktree and branch (blocked/abandoned item).
6. queue  — merge a batch of approved branches as one rebase stack. Green means
   every branch merges in queue order; red means the stack is bisected to the
   minimal failing set, the green branches merge, and each failing one is
   reported as FAIL <id> with its verifier output. Cost is O(log N) verifier
   runs per failing branch. A conflict stops the queue and returns the files.

Every command streams its output and has a hard timeout (120s by default, 60s
for cleanup, configurable via \`worktree\` in the config). Pressing Esc cancels
the running command and kills its process group; the worktree and branch are
kept, and an interrupted rebase/merge is rolled back.

A finish never forces a merge: a conflict is reported with the conflicted files
and leaves the worktree intact so it can be resolved and finished again.

Execution isolation: start also applies the worker sandbox profile — production
and cloud environment variables are scrubbed, egress is deny-by-default with a
package-registry allowlist, and a "risk: high" item runs in Docker (worktree as
the only mount, no network). \`sandbox="off"\` requires a human waiver in the
config. The applied profile is recorded in the merge proof.`

export const Parameters = Schema.Struct({
  action: Schema.Literals(["start", "status", "review", "approve", "finish", "abort", "queue"]).annotate({
    description: "start: create/attach the worktree. status: list task worktrees. review: open the item-review stage — mark the item in_review before the reviewer runs. approve: record the reviewer PASS; the harness finishes. finish: manual recovery/merge. abort: discard. queue: merge several approved branches as one verified rebase stack.",
  }),
  id: Schema.optional(
    Schema.String.annotate({ description: "Roadmap item id (start/status/review/approve/finish/abort). Used as the branch and directory name." }),
  ),
  base: Schema.optional(
    Schema.String.annotate({ description: "Branch to base a new worktree on. Defaults to the trunk's current branch." }),
  ),
  force: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "abort only: discard a worktree that has STAGED (git add-ed) changes. Without it, abort refuses and names the staged files, so prepared work cannot be wiped silently.",
    }),
  ),
  sandbox: Schema.optional(
    Schema.Literals(["auto", "git", "docker", "off"]).annotate({
      description:
        'start only: execution-isolation mode. "auto" (default) = git isolation, docker for risk: high; "git" = files only; "docker" = container with only the worktree mounted; "off" = human waiver only (config sandbox.waiver).',
    }),
  ),
  message: Schema.optional(
    Schema.String.annotate({ description: "Commit message for the worktree's pending work on finish." }),
  ),
  verify: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description:
        "Extra project verifier for action=\"queue\" only; it runs FIRST on the stack, then every item's own `verify` directives from docs/roadmap.json. An empty resolved verifier is refused (an unverified stack is never green). A single id is delegated to finish, which runs only the feature's own directives.",
    }),
  ),
  ids: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description:
        "Branch ids for action=\"queue\", in merge order. The stack is verified once; a red stack is bisected to the failing branch.",
    }),
  ),
})

type Params = Schema.Schema.Type<typeof Parameters>

const RETRY_LIMIT = 3
const attempts = new Map<string, number>()

function requireID(params: Params): string | undefined {
  return params.id ? normalizeID(params.id) : undefined
}

/** An explicit per-call mode overrides the config mode; everything else merges. */
function sandboxSettings(config: SandboxConfig | undefined, mode: SandboxModeInput | undefined): SandboxConfig | undefined {
  if (!config && !mode) return undefined
  return { ...config, ...(mode ? { mode } : {}) }
}

function roadmapRoot(directory: string, worktree: string): string {
  if (worktree && worktree !== "/" && existsSync(path.join(worktree, "docs", "roadmap.json"))) return worktree
  return directory
}

/**
 * The metrics sink for the active roadmap run, or undefined outside a run.
 * A metrics write failure is swallowed inside the sink: telemetry must never
 * fail a worktree operation.
 */
function metricsFor(root: string, sessionID: string) {
  const run = Autopilot.metricsRunId(GoalService.get(sessionID))
  return run ? createFileMetricsSink({ root, run }) : undefined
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
  // Merged work is pending audit: it is the exact reason the audit is due.
  if (!auditPending(goal, summary)) return undefined
  return [
    "A previous merge has not passed the roadmap-wide audit (completion-audit).",
    'Run completion_audit(action="run") in the trunk first. Do not start new worktrees until it passes; items already in flight may finish and merge.',
    goal.audit && !goal.audit.ok ? "The last recorded audit failed." : "",
  ]
    .filter(Boolean)
    .join("\n")
}

function renderStart(
  info: TaskWorktreeInfo,
  created: boolean,
  logPath: string,
  task?: { slug: string; created: boolean; status: string },
  warnings?: string[],
  sandbox?: SandboxRecord,
): string {
  return [
    `${created ? "Created" : "Re-attached"} isolated worktree for "${info.id}".`,
    `directory: ${info.directory}`,
    `branch: ${info.branch}`,
    ...(info.base ? [`base: ${info.base}`] : []),
    ...(sandbox
      ? [
          `sandbox: ${sandbox.profile.mode} (network: ${sandbox.profile.network.mode} with ${sandbox.profile.network.allow.length} host(s), ${sandbox.profile.env_scrubbed.length} env var(s) scrubbed)`,
          ...(sandbox.risk === "high" ? ["risk: high — Docker execution isolation required"] : []),
        ]
      : []),
    ...(task ? [`NUTAUSIK task: ${task.slug} (${task.created ? "created" : "reused"}, ${task.status})`] : []),
    ...(warnings?.length ? warnings.map((warning) => `warning: ${warning}`) : []),
    `log: ${logPath}`,
    "",
    `Run the worker and the reviewer with directory="${info.directory}".`,
    `Call worktree(action="review", id="${info.id}") before the reviewer. An APPROVED review_verdict enqueues and merges the item inside that tool call; approve and finish are fallbacks for a conflict or a legacy verdict.`,
  ].join("\n")
}

function failureOutput(text: string, result: { logPath?: string; worktreeKept?: boolean; merged?: boolean }, attempt: number): string {
  return [
    text,
    "",
    ...(result.worktreeKept ? ["Worktree и ветка сохранены (не удалены)."] : []),
    ...(result.merged ? ["Слияние уже выполнено в trunk."] : ["Trunk не изменён."]),
    retryLine(attempt),
    result.logPath ? `Журнал операции: ${result.logPath}` : "",
  ]
    .filter(Boolean)
    .join("\n")
}

function retryLine(attempt: number): string {
  if (attempt <= 0) return ""
  if (attempt >= RETRY_LIMIT) {
    return `⚠ Лимит повторов (${RETRY_LIMIT}) исчерпан. Разберитесь в причине вручную: повторная попытка не изменит результат.`
  }
  return `Попытка ${attempt} из ${RETRY_LIMIT} не удалась.`
}

function recordAttempt(key: string, ok: boolean): number {
  if (ok) {
    attempts.delete(key)
    return 0
  }
  const next = (attempts.get(key) ?? 0) + 1
  attempts.set(key, next)
  return next
}

/** A compact, live checklist prefix for the TUI renderer. */
function appendEvent(text: string, event: WorktreeProgress): string {
  const line = event.line ?? ""
  switch (event.phase) {
    case "output":
      return text + line
    case "start":
    case "wait":
    case "done":
    case "error":
    case "stall":
    case "timeout":
    case "cancelled":
      return `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`
    default:
      return text
  }
}

function logPathFor(root: string, id: string): string {
  return path.join(Global.Path.data, "logs", `worktree-${id}-${Bun.hash(root).toString(16)}.log`)
}

const MAX_LIVE_OUTPUT = 60_000

/** Run the whole-roadmap audit when this merge drained the run. */
async function auditIfDrained(root: string, sessionID: string): Promise<string | undefined> {
  const goal = GoalService.get(sessionID)
  if (goal?.roadmap !== true) return undefined
  const fresh = await Autopilot.readRoadmap(root)
  if (!auditPending(goal, fresh)) return undefined
  const outcome = await RoadmapAudit.runIfDue({ root, sessionID, goal })
  return outcome.text || undefined
}

export const WorktreeTool = Tool.define(
  "worktree",
  Effect.gen(function* () {
    const lsp = yield* LSP.Service
    const config = yield* Config.Service

    /**
     * Run one worktree operation while streaming its progress into the tool
     * part. The queue decouples the async process callbacks from Effect.
     */
    const runStreaming = Effect.fn("WorktreeTool.runStreaming")(function* <A>(
      root: string,
      id: string,
      _ctx: Tool.Context,
      operation: (options: WorktreeRunOptions) => Promise<A>,
    ) {
      const settings = yield* config.get()
      const worktree = settings.worktree
      const queue = yield* Queue.unbounded<WorktreeProgress>()
      let text = ""
      const path = logPathFor(root, id)

      const fiber = yield* Effect.forkChild(
        Stream.runForEach(Stream.fromQueue(queue), (event) =>
          _ctx.metadata({
            metadata: {
              output: text,
              phase: event.phase,
              step: event.step,
              elapsedMs: event.elapsedMs,
              idleMs: event.idleMs,
              timeoutMs: event.timeoutMs,
              logPath: path,
            },
          }),
        ),
      )

      const metrics = metricsFor(root, _ctx.sessionID)
      const options: WorktreeRunOptions = {
        signal: _ctx.abort,
        ...(metrics ? { metrics } : {}),
        timeoutMs: worktree?.timeout_ms ?? undefined,
        cleanupTimeoutMs: worktree?.cleanup_timeout_ms ?? undefined,
        verifyTimeoutMs: worktree?.verify_timeout_ms ?? undefined,
        stallMs: worktree?.stall_ms ?? undefined,
        onProgress: (event) => {
          // Accumulate synchronously: the stream fiber may be interrupted the
          // instant the operation settles, and the final tool result must carry
          // every line the user already saw.
          text = appendEvent(text, event)
          if (text.length > MAX_LIVE_OUTPUT) text = text.slice(-MAX_LIVE_OUTPUT)
          Queue.offerUnsafe(queue, event)
        },
      }
      const result = yield* Effect.promise(() => operation(options)).pipe(Effect.ensuring(Fiber.interrupt(fiber)))
      return { result, live: text, logPath: path }
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Params, _ctx: Tool.Context): Effect.Effect<Tool.ExecuteResult> =>
        Effect.gen(function* () {
          const ctx = yield* InstanceState.context
          const settings = yield* config.get()
          // Multi-runner is opt-in; the default mode is the single coordinator.
          // Only start/queue enforce the mode: status stays a read-only view.
          const runnerMode = MultiRunner.modeFromConfig(ctx.directory, settings.multi_runner)
          configureGovernor(settings.governor)
          const stale = BuildIdentity.staleReason()

          // A stale server must not mutate a roadmap: its merge/audit state
          // machine may not match the binary on disk (incident 2026-11-04).
          if (stale && params.action !== "status") {
            return {
              title: "Stale harness build",
              output: [stale, `build: ${BuildIdentity.id()}`].join("\n"),
              metadata: { ok: false, buildMismatch: true, buildId: BuildIdentity.id() },
            }
          }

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
            const runnerLines = MultiRunner.describe(ctx.directory)
            const result = yield* Effect.promise(() => status({ root: ctx.directory }))
            if (!result.ok) {
              return { title: "Worktree status failed", output: result.error, metadata: { ok: false } }
            }
            if (result.items.length === 0 && result.reverted.length === 0) {
              return {
                title: "No task worktrees",
                output: [
                  "No isolated task worktrees are active.",
                  ...(runnerLines.length > 0 ? ["", ...runnerLines] : []),
                  "",
                  renderGovernorStatus(),
                  `build: ${BuildIdentity.id()}`,
                ].join("\n"),
                metadata: { ok: true, items: [], reverted: [], buildId: BuildIdentity.id() },
              }
            }
            return {
              title: `${result.items.length} task worktree(s)`,
              output: [
                result.items
                  .map((item) => `${item.id}\n  directory: ${item.directory}\n  branch: ${item.branch}${item.base ? `\n  base: ${item.base}` : ""}`)
                  .join("\n\n"),
                ...(result.unrecorded.length
                  ? [
                      "",
                      "merged-but-unrecorded (branch is in trunk, roadmap does not say merged/done):",
                      ...result.unrecorded.map((id) => `  ${id}`),
                      'Run worktree(action="status") again after the session-start reconciliation, or repair with completion_audit.',
                    ]
                  : []),
                ...(result.reverted.length
                  ? [
                      "",
                      "false merges undone (the task branch carried no commits, so the merge was never proven):",
                      ...result.reverted.map((id) => `  ${id} -> in_progress`),
                      "Resume these items; their worktree and uncommitted work were kept.",
                    ]
                  : []),
                ...(runnerLines.length > 0 ? ["", ...runnerLines] : []),
                "",
                renderGovernorStatus(),
                `build: ${BuildIdentity.id()}`,
              ].join("\n"),
              metadata: {
                ok: true,
                items: result.items,
                unrecorded: result.unrecorded,
                reverted: result.reverted,
                buildId: BuildIdentity.id(),
              },
            }
          }

          if (params.action === "queue") {
            const ids = (params.ids ?? []).map((item) => item.trim()).filter(Boolean)
            if (ids.length === 0) {
              return {
                title: "Merge queue failed",
                output: 'action="queue" needs ids: ["<item>", ...] in merge order.',
                metadata: { ok: false },
              }
            }
            if (runnerMode.mode === "refused") {
              return { title: "Multi-runner refused", output: runnerMode.error, metadata: { ok: false, code: runnerMode.code } }
            }
            // The same project gate for both runner modes: the batch review is
            // a property of the merge, not of who asked for it.
            const projectConfig = yield* config.get()
            const roadmap = roadmapMetadataFromConfig(projectConfig)
            const batchReview = yield* Effect.promise(() =>
              createProjectBatchReviewGate({
                root: ctx.directory,
                settings: semanticSettingsFromConfig(projectConfig),
              }),
            )
            if (runnerMode.mode === "multi") {
              const opened = yield* Effect.promise(() =>
                MultiRunner.open({ root: ctx.directory, runnerId: _ctx.sessionID, settings: runnerMode.settings }),
              )
              if (!opened.ok) {
                return { title: "Multi-runner refused", output: opened.error, metadata: { ok: false, code: opened.code } }
              }
              // Enqueue into the ONE global FIFO, then drain it under the trunk
              // writer lock. Another runner's queued branches merge in the same
              // drain and are audited together.
              MultiRunner.enqueueMerges(ctx.directory, ids)
              const drained = yield* Effect.promise(() =>
                MultiRunner.drainMerges({
                  root: ctx.directory,
                  settings: runnerMode.settings,
                  finishStack: (queued: string[]) =>
                    finishQueue({
                      root: ctx.directory,
                      ids: queued,
                      message: params.message,
                      verify: params.verify ? [...params.verify] : undefined,
                      batchReview,
                      ...(roadmap ? { roadmap } : {}),
                    }),
                }),
              )
              for (const queuedId of drained.merged) yield* lsp.stopWithin(worktreePath(ctx.directory, queuedId))
              // Free each merged item's slot now: the next pool step may be a
              // whole turn away, and this drain already landed in the trunk.
              for (const queuedId of drained.merged) releaseClaim({ root: ctx.directory, id: queuedId })
              if (drained.merged.length > 0) GoalService.markMerged(_ctx.sessionID)
              const title = drained.ok
                ? `Merge queue merged ${drained.merged.length}`
                : drained.conflicts.length > 0
                  ? "Конфликт слияния worktree"
                  : drained.failed.length > 0
                    ? `Merge queue isolated ${drained.failed.join(", ")}`
                    : "Merge queue stopped"
              return {
                title,
                output: [
                  drained.drained
                    ? `global merge queue: ${drained.merged.length} merged, ${drained.failed.length} failed.`
                    : "global merge queue: another runner drained it first; nothing was merged here.",
                  ...(drained.merged.length > 0 ? [`merged: ${drained.merged.join(", ")}`] : []),
                  ...drained.failures.flatMap((failure) => (failure.report ? ["", failure.report] : [])),
                  ...(drained.conflicts.length > 0 ? ["", `conflicted files: ${drained.conflicts.join(", ")}`] : []),
                  ...(drained.error ? ["", drained.error] : []),
                  ...(drained.audit
                    ? ["", `completion-audit (all runners' merges): ${drained.audit.ok ? "passed" : "failed"}`, ...(drained.audit.error ? [drained.audit.error] : [])]
                    : []),
                  ...(drained.drained ? [] : ["", "The queue is durable: run queue again after the trunk writer frees up."]),
                  `build: ${BuildIdentity.id()}`,
                ].join("\n"),
                metadata: {
                  ok: drained.ok,
                  merged: drained.merged,
                  failed: drained.failed,
                  failures: drained.failures,
                  conflicts: drained.conflicts,
                  ...(drained.audit ? { audit: drained.audit } : {}),
                  drained: drained.drained,
                  buildId: BuildIdentity.id(),
                },
              }
            }
            const { result, logPath, live } = yield* runStreaming(ctx.directory, ids[0], _ctx, (options) =>
              finishQueue({
                root: ctx.directory,
                ids,
                message: params.message,
                verify: params.verify ? [...params.verify] : undefined,
                batchReview,
                ...(roadmap ? { roadmap } : {}),
                ...options,
              }),
            )
            for (const id of result.merged) yield* lsp.stopWithin(worktreePath(ctx.directory, id))
            for (const mergedID of result.merged) releaseClaim({ root: ctx.directory, id: mergedID })
            if (result.merged.length > 0) GoalService.markMerged(_ctx.sessionID)
            const roadmapAudit =
              result.merged.length > 0
                ? yield* Effect.promise(() => auditIfDrained(ctx.directory, _ctx.sessionID))
                : undefined
            const title = result.ok
              ? `Merge queue merged ${result.merged.length}`
              : result.conflicts.length > 0
                ? "Конфликт слияния worktree"
                : result.failed.length > 0
                  ? `Merge queue isolated ${result.failed.map((failure) => failure.id).join(", ")}`
                  : "Merge queue stopped"
            return {
              title,
              output: [
                `merge queue: ${result.merged.length} merged, ${result.failed.length} failed, ${result.runs} verifier run(s).`,
                ...(result.merged.length > 0 ? [`merged: ${result.merged.join(", ")}`] : []),
                ...result.failed.flatMap((failure) => ["", failure.report]),
                ...(result.conflicts.length > 0 ? ["", `conflicted files: ${result.conflicts.join(", ")}`] : []),
                ...(result.error ? ["", result.error] : []),
                ...(result.interaction
                  ? ["", "touch map (deterministic precheck, also the 1.27.0 batch-review surface):", ...renderInteractionSurface(result.interaction)]
                  : []),
                ...(result.batchReview ? ["", renderBatchReviewVerdict(result.batchReview)] : []),
                ...(result.worktreeKept ? ["", "Worktree и ветка сохранены (не удалены)."] : []),
                ...(roadmapAudit ? ["", "COMPLETION AUDIT ran now, because nothing is left to start:", "", roadmapAudit] : []),
                ...(result.failed.length > 0
                  ? ["", "Fix a FAIL branch and run the queue again; the green branches are already in the trunk."]
                  : []),
                `log: ${result.logPath ?? logPath}`,
              ].join("\n"),
              metadata: {
                ok: result.ok,
                merged: result.merged,
                failed: result.failed,
                runs: result.runs,
                bisectionRuns: result.bisectionRuns,
                conflicts: result.conflicts,
                single: result.single,
                ...(result.interaction ? { interaction: result.interaction } : {}),
                cancelled: result.cancelled ?? false,
                timedOut: result.timedOut ?? false,
                worktreeKept: result.worktreeKept ?? false,
                logPath: result.logPath ?? logPath,
                progress: live,
                buildId: BuildIdentity.id(),
              },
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
            const settings = yield* config.get()
            if (runnerMode.mode === "refused") {
              return { title: "Multi-runner refused", output: runnerMode.error, metadata: { ok: false, code: runnerMode.code } }
            }
            if (runnerMode.mode === "multi") {
              const opened = yield* Effect.promise(() =>
                MultiRunner.open({ root: ctx.directory, runnerId: _ctx.sessionID, settings: runnerMode.settings }),
              )
              if (!opened.ok) {
                return { title: "Multi-runner refused", output: opened.error, metadata: { ok: false, code: opened.code } }
              }
              // The durable claim is what makes a second runner's attempt fail
              // before it touches the worktree, instead of after it committed.
              const claimed = MultiRunner.claimItem({
                root: ctx.directory,
                item: id,
                runnerId: _ctx.sessionID,
                settings: runnerMode.settings,
              })
              if (!claimed.ok) {
                return {
                  title: "Item held by another runner",
                  output: claimed.error,
                  metadata: { ok: false, code: claimed.code, ...(claimed.owner ? { owner: claimed.owner } : {}) },
                }
              }
            }
            const sandbox = sandboxSettings(settings.sandbox, params.sandbox)
            const { result, logPath, live } = yield* runStreaming(ctx.directory, id, _ctx, (options) =>
              start({ root: ctx.directory, id, base: params.base, ...(sandbox ? { sandbox } : {}), ...options }),
            )
            if (!result.ok) {
              const attempt = recordAttempt(`${_ctx.sessionID}:${id}:start`, false)
              return {
                title: result.cancelled ? "Операция отменена" : result.timedOut ? "Таймаут операции worktree" : "Worktree start failed",
                output: failureOutput(result.error, { logPath: result.logPath ?? logPath }, attempt),
                metadata: {
                  ok: false,
                  cancelled: result.cancelled ?? false,
                  timedOut: result.timedOut ?? false,
                  attempt,
                  retryLimit: RETRY_LIMIT,
                  logPath: result.logPath ?? logPath,
                  progress: live,
                },
              }
            }
            recordAttempt(`${_ctx.sessionID}:${id}:start`, true)
            return {
              title: result.created ? "Worktree created" : "Worktree re-attached",
              output: renderStart(result.info, result.created, result.logPath, result.task, result.warnings, result.sandbox),
              metadata: {
                ok: true,
                created: result.created,
                logPath: result.logPath,
                ...(result.task ? { task: result.task } : {}),
                ...(result.sandbox ? { sandbox: result.sandbox } : {}),
                ...(result.warnings?.length ? { warnings: result.warnings } : {}),
                progress: live,
                buildId: BuildIdentity.id(),
                ...result.info,
              },
            }
          }

          if (params.action === "abort") {
            const { result, logPath, live } = yield* runStreaming(ctx.directory, id, _ctx, (options) =>
              abort({
                root: ctx.directory,
                id,
                ...(params.message ? { reason: params.message } : {}),
                ...(params.force === true ? { force: true } : {}),
                ...options,
              }),
            )
            if (!result.ok) {
              return {
                title: result.cancelled ? "Операция отменена" : "Worktree abort failed",
                output: failureOutput(result.error, { logPath: result.logPath ?? logPath }, 0),
                metadata: { ok: false, cancelled: result.cancelled ?? false, logPath: result.logPath ?? logPath, progress: live },
              }
            }
            // The directory is gone: an LSP attached to it can never serve a
            // useful request again and would only consume RAM until restart.
            if (result.cancelled) {
              return {
                title: "Операция отменена",
                output: [`Удаление worktree для "${id}" прервано пользователем.`, ...result.warnings, `log: ${result.logPath}`]
                  .filter(Boolean)
                  .join("\n"),
                metadata: {
                  ok: false,
                  cancelled: true,
                  logPath: result.logPath,
                  progress: live,
                  ...result.info,
                },
              }
            }
            yield* lsp.stopWithin(result.info.directory)
            MultiRunner.releaseItem(ctx.directory, id, _ctx.sessionID)
            // The item is out of flight: its slot must not stay claimed. Without
            // this the pool kept counting an aborted item against the width (two
            // ghost claims held PM4 at 5 real workers while it reported 7).
            releaseClaim({
              root: ctx.directory,
              id,
              ...(params.message ? { reason: params.message } : {}),
              outcome: "abandoned",
            })
            return {
              title: "Worktree aborted",
              output: [`Discarded the worktree and branch for "${id}".`, ...result.warnings, `log: ${result.logPath}`].join("\n"),
              metadata: { ok: true, logPath: result.logPath, progress: live, ...result.info },
            }
          }

          if (params.action === "review") {
            const { result, logPath, live } = yield* runStreaming(ctx.directory, id, _ctx, (options) =>
              review({ root: ctx.directory, id, ...options }),
            )
            if (!result.ok) {
              return {
                title: "Item review stage failed",
                output: failureOutput(result.error ?? "unknown error", { logPath: result.logPath ?? logPath }, 0),
                metadata: { ok: false, logPath: result.logPath ?? logPath, progress: live },
              }
            }
            return {
              title: "Item review started",
              output: [
                `"${id}" is now in_review (item-review stage; not merged, not complete).`,
                `Spawn the reviewer with directory="<worktree>" and review it against its acceptance criteria.`,
                `The reviewer records its verdict with the review_verdict tool; without it approve and finish refuse.`,
                `An APPROVED verdict enqueues and merges the item inside that same tool call — no model turn between verdict and merge. approve is a fallback, not the normal path.`,
                ...(result.warnings.length ? ["", "warnings:", ...result.warnings.map((item) => `  ${item}`)] : []),
              ].join("\n"),
              metadata: { ok: true, changed: result.changed, logPath: result.logPath ?? logPath, progress: live },
            }
          }

          if (params.action === "approve") {
            const metrics = metricsFor(ctx.directory, _ctx.sessionID)
            const result = yield* Effect.promise(() =>
              approve({ root: ctx.directory, id, ...(metrics ? { metrics } : {}) }),
            )
            if (!result.ok) {
              return {
                title: "Worktree approve failed",
                output: failureOutput(result.error ?? "unknown error", { logPath: result.logPath }, 0),
                metadata: { ok: false, logPath: result.logPath },
              }
            }
            return {
              title: "Worktree approved",
              output: [
                `"${id}" is approved (the reviewer's APPROVED verdict is recorded and current).`,
                "An APPROVED verdict already enqueued and merged the item inside the reviewer's review_verdict call; if the roadmap status is merged, nothing is left to do here.",
                "If the verdict was recorded before auto-merge and the item is still in_review, the harness finishes it on the next step — do not call finish yourself.",
                "If the harness reports a conflict or an auto-finish failure, resolve it in the worktree and call finish manually.",
              ].join("\n"),
              metadata: { ok: true, changed: result.changed, logPath: result.logPath },
            }
          }

          const key = `${_ctx.sessionID}:${id}:finish`
          const finishSettings = yield* config.get()
          const finishRoadmap = roadmapMetadataFromConfig(finishSettings)
          const { result, logPath, live } = yield* runStreaming(ctx.directory, id, _ctx, (options) =>
            finish({
              root: ctx.directory,
              id,
              message: params.message,
              ...(finishSettings.sandbox ? { sandbox: finishSettings.sandbox } : {}),
              ...(finishRoadmap ? { roadmap: finishRoadmap } : {}),
              ...options,
            }),
          )
          if (!result.ok) {
            const attempt = recordAttempt(key, false)
            const title = result.cancelled
              ? "Операция отменена"
              : result.timedOut
                ? "Таймаут операции worktree"
                : result.conflicts?.length
                  ? "Конфликт слияния worktree"
                  : "Worktree finish failed"
            return {
              title,
              output: failureOutput(result.error, { ...result, logPath: result.logPath ?? logPath }, attempt),
              metadata: {
                ok: false,
                conflicts: result.conflicts ?? [],
                ...(result.audit ? { audit: result.audit } : {}),
                merged: result.merged ?? false,
                ...(result.rolledBack ? { rolledBack: true } : {}),
                cancelled: result.cancelled ?? false,
                timedOut: result.timedOut ?? false,
                worktreeKept: result.worktreeKept ?? false,
                attempt,
                retryLimit: RETRY_LIMIT,
                logPath: result.logPath ?? logPath,
                progress: live,
              },
            }
          }
          recordAttempt(key, true)
          // Same cleanup on the success path: `finish` removes the directory.
          yield* lsp.stopWithin(result.info.directory)
          releaseClaim({ root: ctx.directory, id })
          GoalService.markMerged(_ctx.sessionID)
          // Completion audit is part of the merge cycle, not a separate conductor step.
          // When this merge drains the run (nothing in flight, nothing ready),
          // run the whole-roadmap audit here so this tool reports the real
          // verdict. Leaving it to the turn boundary made the conductor stop
          // with "audit pending" while the verdict was still unwritten.
          const roadmapAudit = yield* Effect.promise(() => auditIfDrained(ctx.directory, _ctx.sessionID))
          return {
            title: roadmapAudit
              ? `Worktree merged — ${roadmapAudit.startsWith("Completion audit (whole roadmap) — PASS") ? "audit PASS" : "audit needs attention"}`
              : "Worktree merged",
            output: [
              // First line: the merge changed the stop state, so say where the
              // run stands now instead of making the conductor re-read it.
              formatResumeState(resumeState(ctx.directory)),
              "",
              `Merged "${id}" into the trunk${result.sha ? ` at ${result.sha.slice(0, 12)}` : ""}.`,
              `branch: ${result.info.branch}`,
              result.committed ? "committed: yes" : "committed: no (worktree was already committed)",
              `merge audit: ${result.audit.ok ? "PASS" : "FAIL"} (${result.audit.checks.length} checks)`,
              `log: ${result.logPath}`,
              ...(result.warnings.length ? ["", "warnings:", ...result.warnings.map((item) => `  ${item}`)] : []),
              "",
              `The worktree and branch were removed. "${id}" is now merged — NOT completed.`,
              ...(roadmapAudit
                ? ["", "COMPLETION AUDIT ran now, because nothing is left to start:", "", roadmapAudit]
                : ['Completion audit runs automatically as soon as the run has nothing left to start.']),
              'Do NOT mark it done: a passing audit promotes it; a failing one returns it to in_progress.',
            ].join("\n"),
            metadata: {
              ok: true,
              buildId: BuildIdentity.id(),
              sha: result.sha,
              committed: result.committed,
              audit: result.audit,
              verify: result.verify,
              logPath: result.logPath,
              progress: live,
              ...result.info,
            },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
