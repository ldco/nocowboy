import * as Tool from "./tool"
import DESCRIPTION from "./task.txt"
import { ToolJsonSchema } from "./json-schema"
import { BackgroundJob } from "@/background/job"
import { Bus } from "@/bus"
import { Session } from "@/session/session"
import { SessionID, MessageID } from "../session/schema"
import { ModelID, ProviderID } from "../provider/schema"
import { MessageV2 } from "../session/message-v2"
import { Agent } from "../agent/agent"
import { deriveSubagentSessionPermission } from "../agent/subagent-permissions"
import type { SessionPrompt } from "../session/prompt"
import { SessionStatus } from "@/session/status"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { KiloTask } from "../nocowboy/tool/task"
import { KiloCostPropagation } from "../nocowboy/session/cost-propagation"
import { sumStepTokens } from "../nocowboy/phase-cost"
import { recordPhase } from "../nocowboy/phase-cost-store"
import { NoCowboySessionProcessor } from "../nocowboy/session/processor"
import * as SpecContract from "../nocowboy/spec/contract" // nocowboy_change - delegation contract warning
import { NoCowboySession } from "../nocowboy/session"
import * as WorkspaceLease from "../nocowboy/workspace/lease"
import { Activity } from "../nocowboy/session/activity" // nocowboy_change
import { MemoryAdmission } from "../nocowboy/session/memory-admission" // nocowboy_change - ADR-013/016 subagent admission
import {
  attemptBudgetText,
  maxRuntimeFailureText,
  stalledFailureText,
  stalledNoticeText,
  subagentMaxRuntimeMs,
  subagentStallTimeoutMs,
} from "../nocowboy/session/watchdog" // nocowboy_change
import { errorMessage } from "@/util/error"
import { secondPhasePrompt, reviewNeedsEscalation } from "@/nocowboy/review/cascade"
import { resumeDiagnostic } from "@/nocowboy/tool/resume" // nocowboy_change - resume diagnostics
import {
  MAX_TASK_ATTEMPTS,
  directoryForSession,
  nextTaskRecord,
  parentAbortExempts,
  readTaskRecord,
  readWorkerSession,
  recordWorkerSession,
  resumeDecision,
  resumeItemId,
  worktreeItemId,
  writeTaskRecord,
} from "@/nocowboy/roadmap/worker-session" // nocowboy_change - one worker per roadmap item
import { TuiEvent } from "@/cli/cmd/tui/event"
import { Cause, Duration, Effect, Exit, Fiber, Option, Schema, Scope } from "effect"
import path from "path"
import { realpathSync } from "node:fs"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { InstanceState } from "@/effect/instance-state"
import { InstanceRef } from "@/effect/instance-ref"
import { InstanceStore } from "@/project/instance-store"
import type { InstanceContext } from "@/project/instance-context"
import { EffectBridge } from "@/effect/bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { sharedProviderGovernor } from "@/nocowboy/governor/provider"
import { configureGovernor } from "@/nocowboy/governor/runtime"
import { GoalService } from "@/nocowboy/session/goal"
import { Autopilot } from "@/nocowboy/session/autopilot"
import { createFileMetricsSink } from "@/nocowboy/roadmap/metrics"
import { freshSubagentGate } from "@/nocowboy/autopilot/dispatch-budget"
import { BACKGROUND_DESCRIPTION } from "@/tool/task-background"
import * as Log from "@nocowboy/core/util/log" // nocowboy_change

const logWatchdog = Log.create({ service: "subagent.watchdog" }) // nocowboy_change
const logContract = Log.create({ service: "task.contract" }) // nocowboy_change

export interface TaskPromptOps {
  cancel(sessionID: SessionID): Effect.Effect<void>
  resolvePromptParts(template: string): Effect.Effect<SessionPrompt.PromptInput["parts"]>
  prompt(input: SessionPrompt.PromptInput): Effect.Effect<MessageV2.WithParts>
  loop(input: SessionPrompt.LoopInput): Effect.Effect<MessageV2.WithParts>
}

const id = "task"

const BaseParameters = Schema.Struct({
  description: Schema.String.annotate({ description: "A short (3-5 words) description of the task" }),
  prompt: Schema.String.annotate({ description: "The task for the agent to perform" }),
  subagent_type: Schema.String.annotate({ description: "The type of specialized agent to use for this task" }),
  task_id: Schema.optional(Schema.String).annotate({
    description:
      "This should only be set if you mean to resume a previous task (you can pass a prior task_id and the task will continue the same subagent session as before instead of creating a fresh one)",
  }),
  command: Schema.optional(Schema.String).annotate({ description: "The command that triggered this task" }),
  directory: Schema.optional(
    Schema.String.annotate({
      description:
        "Run the subagent in this directory inside the project (e.g. an isolated task worktree). Paths resolve against the current workspace. Use this to keep a roadmap stage out of the human's working tree.",
    }),
  ),
})

export const Parameters = Schema.Struct({
  description: Schema.String.annotate({ description: "A short (3-5 words) description of the task" }),
  prompt: Schema.String.annotate({ description: "The task for the agent to perform" }),
  subagent_type: Schema.String.annotate({ description: "The type of specialized agent to use for this task" }),
  task_id: Schema.optional(Schema.String).annotate({
    description:
      "This should only be set if you mean to resume a previous task (you can pass a prior task_id and the task will continue the same subagent session as before instead of creating a fresh one)",
  }),
  command: Schema.optional(Schema.String).annotate({ description: "The command that triggered this task" }),
  directory: Schema.optional(
    Schema.String.annotate({
      description:
        "Run the subagent in this directory inside the project (e.g. an isolated task worktree). Paths resolve against the current workspace. Use this to keep a roadmap stage out of the human's working tree.",
    }),
  ),
  background: Schema.optional(Schema.Boolean).annotate({
    description: "When true, launch the subagent in the background and return immediately",
  }),
})

function output(sessionID: SessionID, text: string) {
  return [
    `task_id: ${sessionID} (for resuming to continue this task if needed)`,
    "",
    "<task_result>",
    text,
    "</task_result>",
  ].join("\n")
}

function backgroundOutput(sessionID: SessionID) {
  return [
    `task_id: ${sessionID} (for polling this task with task_status)`,
    "state: running",
    "",
    "<task_result>",
    "Background task started. Continue your current work and call task_status when you need the result.",
    "</task_result>",
  ].join("\n")
}

function backgroundMessage(input: {
  sessionID: SessionID
  description: string
  state: "completed" | "error"
  text: string
}) {
  const tag = input.state === "completed" ? "task_result" : "task_error"
  const title =
    input.state === "completed"
      ? `Background task completed: ${input.description}`
      : `Background task failed: ${input.description}`
  return [title, `task_id: ${input.sessionID}`, `state: ${input.state}`, "", `<${tag}>`, input.text, `</${tag}>`].join(
    "\n",
  )
}

function errorText(error: unknown) {
  if (error instanceof Error) return error.message
  return String(error)
}

// Provider APIs reject an unavailable model at request time (e.g. Moonshot's
// "Not found the model X or Permission denied"). Such failures happen on the
// first call, before any tool side effects, so retrying with a fallback model
// is safe.
function isModelUnavailableError(error: unknown) {
  const message = errorText(error).toLowerCase()
  return /not found the model|model not found|unknown model|unsupported model|model does not exist/.test(message)
}

export const TaskTool = Tool.define(
  id,
  Effect.gen(function* () {
    const agent = yield* Agent.Service
    const background = yield* BackgroundJob.Service
    const bus = yield* Bus.Service
    const config = yield* Config.Service
    const sessions = yield* Session.Service
    const provider = yield* Provider.Service
    const scope = yield* Scope.Scope
    const status = yield* SessionStatus.Service
    const flags = yield* RuntimeFlags.Service
    const activity = yield* Activity.Service // nocowboy_change

    const storeOption = yield* Effect.serviceOption(InstanceStore.Service)

    type Isolation = { parent: InstanceContext; worktree: InstanceContext }

    const runIn = Effect.fn("TaskTool.execute")(function* (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
      isolation?: Isolation,
    ) {
      // Completion injection and background-job registration belong to the
      // parent workspace; the work itself belongs to the isolated directory.
      // Effects resolve InstanceRef at execution time, so each side is wrapped
      // explicitly instead of relying on the ambient context.
      const asParent = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        isolation ? effect.pipe(Effect.provideService(InstanceRef, isolation.parent)) : effect
      const asWorktree = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        isolation ? effect.pipe(Effect.provideService(InstanceRef, isolation.worktree)) : effect
      const cfg = yield* config.get()
      configureGovernor(cfg.governor)
      // A delegation without the five-part spec contract is a discipline gap, not
      // a hard error: warn so it is visible, then proceed.
      const contractWarning = SpecContract.contractWarning(params.prompt)
      if (contractWarning) logContract.warn(contractWarning, { subagent_type: params.subagent_type })
      const runInBackground = params.background === true
      if (runInBackground && !flags.experimentalBackgroundSubagents) {
        return yield* Effect.fail(new Error("Background subagents require KILO_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true"))
      }

      if (!ctx.extra?.bypassAgentCheck) {
        yield* ctx.ask({
          permission: id,
          patterns: [params.subagent_type],
          always: ["*"],
          metadata: {
            description: params.description,
            subagent_type: params.subagent_type,
          },
        })
      }

      const next = yield* agent.get(params.subagent_type)
      if (!next) {
        return yield* Effect.fail(new Error(`Unknown agent type: ${params.subagent_type} is not a valid agent type`))
      }
      KiloTask.validate(next, params.subagent_type)

      const canTask = KiloTask.nestedTask()
      const canTodo = next.permission.some((rule) => rule.permission === "todowrite")

      const taskID = params.task_id
      // One worker per roadmap item: a fresh worker call for a task worktree
      // resumes the session that already worked there instead of paying for a
      // brand-new context that re-reads the project (the 2026-11-06 incident
      // re-dispatched DS-17 from scratch nine times). The explicit task_id
      // always wins; the record is only a fallback for a fresh call.
      // A resume key exists for every task directory, not only a managed
      // worktree. The 2026-11-06 incident ran the audit repair in the trunk and
      // re-dispatched seven fresh workers because the trunk had no key at all.
      const workerItem = isolation ? resumeItemId(isolation.worktree.directory, isolation.parent.directory) : undefined
      const worktreeScoped = isolation
        ? worktreeItemId(isolation.worktree.directory, isolation.parent.directory) !== undefined
        : false
      const recordedID =
        !taskID && workerItem && isolation
          ? readWorkerSession(isolation.parent.directory, workerItem, params.subagent_type)
          : undefined
      const record =
        !taskID && workerItem && isolation
          ? readTaskRecord(isolation.parent.directory, workerItem, params.subagent_type)
          : undefined
      const explicitSession = taskID
        ? yield* sessions.get(SessionID.make(taskID)).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      const recordedSession = recordedID
        ? yield* sessions.get(SessionID.make(recordedID)).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      const decision = resumeDecision({
        explicitTaskID: taskID,
        recordedID,
        found: !!recordedSession,
        parentMatches: recordedSession ? recordedSession.parentID === ctx.sessionID : undefined,
        worktree: worktreeScoped,
        record,
      })
      // A retry loop must become a terminal escalation, never a third fresh
      // worker. An explicit task_id is the deliberate override.
      if (decision === "exhausted" && recordedSession) {
        return {
          title: params.description,
          metadata: { parentSessionId: ctx.sessionID, sessionId: recordedSession.id } as Record<string, any>,
          output: attemptBudgetText({
            description: params.description,
            taskID: recordedSession.id,
            attempts: record?.attempts ?? MAX_TASK_ATTEMPTS,
            max: MAX_TASK_ATTEMPTS,
          }),
        }
      }
      const reuseRecorded = decision === "resume" ? recordedSession : undefined
      const session = explicitSession ?? reuseRecorded
      const autoResumed = !taskID && reuseRecorded !== undefined
      // nocowboy_change - resume diagnostics: a task_id that cannot be resumed
      // (unknown/expired, or not a child of this session) fails with a clear
      // reason instead of silently creating a fresh session.
      const resume = resumeDiagnostic({
        taskID,
        found: !!session,
        parentMatches: session ? session.parentID === ctx.sessionID : undefined,
      })
      if (!resume.ok) return yield* Effect.fail(new Error(resume.error))
      // A stale task_id keeps the resume-or-create fallback, but the notice is
      // surfaced in the output so the caller never believes it resumed a task.
      const withResumeNotice = (text: string) => {
        const notes: string[] = []
        if (resume.warning) notes.push(resume.warning)
        if (autoResumed && session) {
          notes.push(
            `resumed worker ${session.id} for ${workerItem === "__trunk__" ? "the trunk" : workerItem} (one worker per item; pass task_id to continue it)`,
          )
        }
        return notes.length > 0 ? `${notes.join("\n\n")}\n\n${text}` : text
      }
      const parent = yield* sessions.get(ctx.sessionID)
      const parentAgent = parent.agent
        ? yield* agent.get(parent.agent).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      const caller = yield* agent.get(ctx.agent)
      const rules = KiloTask.inherited({ caller, session: parent, mcp: cfg.mcp })
      if (session) {
        session.permission = KiloTask.merge(
          session.permission ?? [],
          deriveSubagentSessionPermission({
            parentSessionPermission: parent.permission ?? [],
            parentAgent,
            subagent: next,
          }),
          KiloTask.permissions(rules),
        )
        yield* sessions.setPermission({ sessionID: session.id, permission: session.permission })
      }
      // Memory admission (ADR-013, ADR-016): a fresh subagent is a new session
      // holding its own context in this process. Several at once pushed the
      // instance past the launcher SIGTERM threshold, and that killed every
      // in-flight worker mid-tool — reported to the user as "Interrupted by a
      // restart" (2026-11-11). The checkpoint defers with backoff and relief,
      // then admits when memory frees; only an exhausted bounded wait refuses
      // the spawn with an actionable result. Resuming an existing session
      // allocates no new context and stays allowed without admission.
      if (!session) {
        const goal = GoalService.get(ctx.sessionID)
        const refusal =
          goal && goal.auto === true && goal.roadmap !== true
            ? freshSubagentGate({ title: params.description, parentSessionId: ctx.sessionID })
            : undefined
        if (refusal) return refusal
        const admissionCfg = (yield* config.getGlobal()).budget
        // Internal seam: tests bound the wait so a refusal path does not sleep
        // the full default. Production reads the process-wide budget instead.
        const waitOverride = typeof ctx.extra?.admissionWaitMs === "number" ? ctx.extra.admissionWaitMs : undefined
        const admitted = yield* MemoryAdmission.await({
          source: "a subagent (worker/reviewer/...)",
          hint: "Next: let the running workers finish, close a session, or raise budget.max_rss_mb.",
          limitMs: waitOverride ?? admissionCfg?.admission_wait_ms ?? MemoryAdmission.DEFAULT_ADMISSION_WAIT_MS,
        })
        if (!admitted.ok) {
          return {
            title: params.description,
            metadata: { parentSessionId: ctx.sessionID, memory: admitted.refusal } as Record<string, any>,
            output:
              admitted.refusal?.reason ??
              "Memory budget exceeded: refusing to start a subagent. Wait for the running workers to finish.",
          }
        }
      }
      const platform = NoCowboySession.resolvePlatform(ctx.sessionID)
      const nextSession =
        session ??
        (yield* sessions.create({
          parentID: ctx.sessionID,
          title: params.description + ` (@${next.name} subagent)`,
          platform,
          permission: KiloTask.merge(
            deriveSubagentSessionPermission({
              parentSessionPermission: parent.permission ?? [],
              parentAgent,
              subagent: next,
            }),
            cfg.experimental?.primary_tools?.map((item) => ({
              pattern: "*",
              action: "allow" as const,
              permission: item,
            })) ?? [],
            KiloTask.permissions(rules),
          ),
        }))
      if (workerItem && isolation) recordWorkerSession(isolation.parent.directory, workerItem, params.subagent_type, nextSession.id)
      NoCowboySession.register({ id: nextSession.id, parentID: ctx.sessionID, platform })
      // The subagent inherits this process's workspace lease but may write only
      // in the item worktree it was given. Registering the session is what lets
      // the tool gate accept its edits there and refuse them anywhere else.
      if (isolation) WorkspaceLease.registerSubagent(nextSession.id, isolation.worktree.directory)

      const msg = yield* MessageV2.get({ sessionID: ctx.sessionID, messageID: ctx.messageID }).pipe(Effect.orDie)
      if (msg.info.role !== "assistant") return yield* Effect.fail(new Error("Not an assistant message"))

      const selected = yield* KiloTask.resolveModel({
        name: next.name,
        agent: next,
        config: cfg,
        parent: {
          modelID: msg.info.modelID,
          providerID: msg.info.providerID,
        },
        variant: msg.info.variant,
        provider,
      })
      const model = selected.model
      const variant = selected.variant
      const fallback = selected.fallback
      const metadata = {
        parentSessionId: ctx.sessionID,
        sessionId: nextSession.id,
        model,
        variant,
        ...(runInBackground ? { background: true } : {}),
      }

      yield* ctx.metadata({
        title: params.description,
        metadata,
      })

      const ops = ctx.extra?.promptOps as TaskPromptOps
      if (!ops) return yield* Effect.fail(new Error("TaskTool requires promptOps in ctx.extra"))
      const runCancel = yield* EffectBridge.make()
      // Every subagent call draws from one process-wide provider bucket. The
      // permit is held for the whole subagent turn (stream + tool work), which
      // is the unit whose model usage the roadmap attributes to an item.
      const providerGovernor = sharedProviderGovernor()
      const metricsRun = Autopilot.metricsRunId(GoalService.get(ctx.sessionID))
      const waitMetrics =
        metricsRun && isolation && workerItem
          ? createFileMetricsSink({ root: isolation.parent.directory, run: metricsRun })
          : undefined

      const runTask = Effect.fn("TaskTool.runTask")(function* () {
        const attempt = (
          target: { providerID: ProviderID; modelID: ModelID },
          targetVariant?: string,
          prompt = params.prompt,
        ) =>
          Effect.gen(function* () {
            const parts = yield* ops.resolvePromptParts(prompt)
            NoCowboySessionProcessor.markReviewTelemetry(parts, params.command)
            const acquire = Effect.tryPromise({
              try: () =>
                providerGovernor.acquire({
                  provider: target.providerID,
                  signal: ctx.abort,
                }),
              catch: (error) => (error instanceof Error ? error : new Error(String(error))),
            }).pipe(
              Effect.tap((permit) =>
                Effect.sync(() => {
                  if (permit.waitMs > 0 && workerItem && waitMetrics) {
                    waitMetrics.recordWait({
                      item: workerItem,
                      kind: "provider",
                      label: `${target.providerID}/${target.modelID}`,
                      ms: permit.waitMs,
                    })
                  }
                }),
              ),
            )
            const result = yield* Effect.acquireUseRelease(
              acquire,
              () =>
                ops.prompt({
                  messageID: MessageID.ascending(),
                  sessionID: nextSession.id,
                  model: {
                    modelID: target.modelID,
                    providerID: target.providerID,
                  },
                  variant: targetVariant,
                  agent: next.name,
                  tools: {
                    question: false,
                    ...(canTodo ? {} : { todowrite: false }),
                    ...(canTask ? {} : { task: false }),
                    ...Object.fromEntries((cfg.experimental?.primary_tools ?? []).map((item) => [item, false])),
                  },
                  parts,
                }),
              (permit) => Effect.sync(() => permit.release()),
            )
            if (result.info.role === "assistant" && result.info.error) {
              return yield* Effect.fail(new Error(errorMessage(result.info.error)))
            }
            // kilocode_change start - ignore synthetic/ignored/empty text parts (e.g. the memory
            // marker appended after the answer) when picking the task result. Without this the
            // parent agent receives an empty <task_result> and the subagent answer is lost.
            // Ported from KiloCode upstream bf7848cb48 (v7.5.6, #13493), fixes #13469.
            return (
              result.parts
                .filter((item): item is MessageV2.TextPart => item.type === "text")
                .findLast((item) => !item.synthetic && !item.ignored && item.text.length > 0)?.text ?? ""
            )
            // kilocode_change end
          })

        const first = yield* attempt(model, variant).pipe(
          Effect.catchCause((cause) => {
            if (!fallback || !isModelUnavailableError(Cause.squash(cause))) return Effect.failCause(cause)
            return attempt(fallback.model, fallback.variant)
          }),
        )

        // Cross-model review cascade, phase 2: let a different model verify the
        // first review. Failures here degrade to the first review instead of
        // failing the whole task.
        const second = selected.second
        if (!second) return first
        // Cross-model cascade is an escalation: a clean APPROVED first review
        // ends here; only a REJECTED/ambiguous review pays the second phase.
        if (!reviewNeedsEscalation(first)) return first
        const secondReview = yield* attempt(second, undefined, secondPhasePrompt(params.prompt, first)).pipe(
          Effect.catchCause(() => Effect.succeed("")),
        )
        if (!secondReview) return first
        return [
          `## Review phase 1 — ${model.providerID}/${model.modelID}`,
          "",
          first,
          "",
          `## Review phase 2 — ${second.providerID}/${second.modelID}`,
          "",
          secondReview,
        ].join("\n")
      })

      // nocowboy_change — subagent hang watchdog.
      // Race the child prompt against a per-session idle watchdog (and an
      // optional absolute wall-clock cap). A subagent that produces no progress
      // must never block the parent forever: on trip we cancel the child session
      // and fail with a clear, actionable error.
      const stallMs = subagentStallTimeoutMs({ flags, config: cfg })
      const maxMs = subagentMaxRuntimeMs({ flags, config: cfg })
      type WatchdogOutcome =
        | { kind: "done"; text: string }
        | { kind: "failed"; cause: Cause.Cause<unknown> }
        | { kind: "stalled" }
        | { kind: "max" }
      // ADR-027: a watchdog trip is a REAL failed attempt, not a parent abort.
      // Without this the durable record never increments on a trip and the
      // conductor re-dispatches the same reviewer forever (the PM4 6-hour loop).
      let watchdogTripped = false
      const guardedRun = Effect.fn("TaskTool.guardedRun")(function* () {
        yield* activity.touch(nextSession.id)
        const startedAt = Date.now()
        // ADR-013: the child runs in its own fiber so a watchdog can observe it
        // WITHOUT interrupting it. The first stall is a warning — the child
        // keeps its context and continues — and only twice the threshold
        // cancels it. Killing at the first sign threw away work the user paid
        // for, once per attempt.
        const runFiber = yield* runTask().pipe(
          Effect.map((text): WatchdogOutcome => ({ kind: "done", text })),
          // Watchers must not fail: raceAllFirst returns the first SUCCESS.
          // Convert a failed run into an outcome we re-raise after the race.
          Effect.catchCause((cause): Effect.Effect<WatchdogOutcome> => Effect.succeed({ kind: "failed", cause })),
          Effect.forkIn(scope, { startImmediately: true }),
        )

        // One absolute deadline from the start: it must not be re-armed on each
        // escalation, or a slow child would reset its own wall-clock cap.
        const maxWatcher = () =>
          maxMs > 0
            ? Effect.sleep(Duration.millis(Math.max(0, maxMs - (Date.now() - startedAt)))).pipe(
                Effect.map((): WatchdogOutcome => ({ kind: "max" })),
              )
            : undefined

        const raceOnce = (windowMs?: number) => {
          const max = maxWatcher()
          return Effect.raceAllFirst([
            Fiber.join(runFiber),
            ...(windowMs !== undefined && windowMs > 0
              ? [
                  activity
                    .waitUntilIdle(nextSession.id, windowMs)
                    .pipe(Effect.map((): WatchdogOutcome => ({ kind: "stalled" }))),
                ]
              : []),
            ...(max ? [max] : []),
          ])
        }

        let outcome: WatchdogOutcome = yield* raceOnce(stallMs > 0 ? stallMs : undefined)
        if (outcome.kind === "stalled") {
          const idle = yield* activity.idleFor(nextSession.id)
          const idleMs = idle ? Duration.toMillis(idle) : stallMs
          logWatchdog.warn("subagent stall notice", { sessionID: nextSession.id, idleMs, stallMs })
          yield* bus
            .publish(TuiEvent.ToastShow, {
              title: "Subagent is slow",
              message: stalledNoticeText({ description: params.description, idleMs, thresholdMs: stallMs }),
              variant: "warning",
              duration: 8000,
            })
            .pipe(Effect.ignore)
          // Second chance: the same child, its context intact, gets until twice
          // the threshold before it is cancelled.
          outcome = yield* raceOnce(stallMs * 2)
        }

        // raceAllFirst: the first watcher to SUCCEED wins and the losers are
        // interrupted. A failed run is wrapped as `kind: "failed"` above, so an
        // immediate runTask error surfaces right away instead of waiting for the
        // stall window. The run fiber is joined, never cancelled, by a watcher.
        const settled: WatchdogOutcome = outcome
        if (settled.kind === "done") {
          if (params.subagent_type === "worker" || params.subagent_type === "reviewer") {
            const msgs = yield* sessions.messages({ sessionID: nextSession.id })
            recordPhase({
              phase: params.subagent_type,
              tokens: sumStepTokens(msgs),
              item: params.description,
              wallMs: Date.now() - startedAt,
            })
          }
          return settled.text
        }
        if (settled.kind === "failed") return yield* Effect.failCause(settled.cause)

        // The watchdog is cancelling a live attempt: mark it so the durable
        // attempt record counts this as a failure (see the finalizers below).
        watchdogTripped = true
        const idle = yield* activity.idleFor(nextSession.id)
        const idleMs = idle ? Duration.toMillis(idle) : stallMs
        yield* ops.cancel(nextSession.id).pipe(Effect.ignore)
        logWatchdog.warn("subagent watchdog tripped", {
          sessionID: nextSession.id,
          reason: settled.kind,
          idleMs,
          stallMs,
          maxMs,
        })
        return yield* Effect.fail(
          new Error(
            settled.kind === "max"
              ? maxRuntimeFailureText({
                  description: params.description,
                  subagent: params.subagent_type,
                  sessionID: nextSession.id,
                  maxRuntimeMs: maxMs,
                })
              : stalledFailureText({
                  description: params.description,
                  subagent: params.subagent_type,
                  sessionID: nextSession.id,
                  idleMs,
                  thresholdMs: stallMs,
                }),
          ),
        )
      })
      const runTaskGuarded = () =>
        guardedRun().pipe(Effect.ensuring(activity.remove(nextSession.id).pipe(Effect.ignore)))

      const resumeWhenIdle: (input: { userID: MessageID; state: "completed" | "error" }) => Effect.Effect<void> =
        Effect.fn("TaskTool.resumeWhenIdle")(function* (input: { userID: MessageID; state: "completed" | "error" }) {
          const latest = yield* sessions
            .findMessage(ctx.sessionID, (item) => item.info.role === "user")
            .pipe(Effect.orDie)
          if (Option.isNone(latest)) return
          if (latest.value.info.id !== input.userID) return
          if ((yield* status.get(ctx.sessionID)).type !== "idle") {
            yield* Effect.sleep("300 millis")
            return yield* resumeWhenIdle(input)
          }
          yield* bus.publish(TuiEvent.ToastShow, {
            title: input.state === "completed" ? "Background task complete" : "Background task failed",
            message:
              input.state === "completed"
                ? `Background task "${params.description}" finished. Resuming the main thread.`
                : `Background task "${params.description}" failed. Resuming the main thread.`,
            variant: input.state === "completed" ? "success" : "error",
            duration: 5000,
          })
          yield* ops
            .loop({ sessionID: ctx.sessionID })
            .pipe(Effect.ignore, Effect.forkIn(scope, { startImmediately: true }))
        })

      const continueIfIdle = Effect.fn("TaskTool.continueIfIdle")(function* (input: {
        userID: MessageID
        state: "completed" | "error"
      }) {
        yield* resumeWhenIdle(input).pipe(Effect.ignore, Effect.forkIn(scope, { startImmediately: true }))
      })

      const inject = Effect.fn("TaskTool.injectBackgroundResult")(function* (
        state: "completed" | "error",
        text: string,
      ) {
        yield* asParent(
          Effect.gen(function* () {
            const currentParent = yield* sessions.get(ctx.sessionID)
            const message = yield* ops.prompt({
              sessionID: ctx.sessionID,
              noReply: true,
              agent: currentParent.agent ?? ctx.agent,
              parts: [
                {
                  type: "text",
                  synthetic: true,
                  text: backgroundMessage({
                    sessionID: nextSession.id,
                    description: params.description,
                    state,
                    text,
                  }),
                },
              ],
            })
            yield* continueIfIdle({ userID: message.info.id, state })
          }),
        )
      })

      const existing = yield* asParent(background.get(nextSession.id))
      if (existing?.status === "running") {
        return yield* Effect.fail(
          new Error(`Task ${nextSession.id} is already running. Use task_status to check progress.`),
        )
      }

      if (runInBackground) {
        if (workerItem && isolation) {
          yield* Effect.sync(() =>
            writeTaskRecord(isolation.parent.directory, workerItem, params.subagent_type, {
              state: "running",
              attempts: record?.attempts ?? 0,
            }),
          )
        }
        const info = yield* asParent(background.start({
          id: nextSession.id,
          type: id,
          title: params.description,
          metadata,
          run: asWorktree(
            Effect.acquireUseRelease(
              KiloCostPropagation.childCost(sessions, nextSession.id),
              () =>
                runTaskGuarded().pipe(
                  Effect.tap((text) => inject("completed", text).pipe(Effect.ignore)),
                  Effect.catchCause((cause) =>
                    (Cause.hasInterruptsOnly(cause)
                      ? Effect.void
                      : inject("error", errorText(Cause.squash(cause))).pipe(Effect.ignore)
                    ).pipe(Effect.andThen(Effect.failCause(cause))),
                  ),
                ),
              (costBefore, exit) =>
                Effect.gen(function* () {
                  if (workerItem && isolation) {
                    // A parent abort (TUI restart, /stop) is not a failed attempt.
                    const nextRecord = nextTaskRecord(Exit.isSuccess(exit), parentAbortExempts(ctx.abort.aborted, watchdogTripped), record)
                    yield* Effect.sync(() =>
                      writeTaskRecord(isolation.parent.directory, workerItem, params.subagent_type, nextRecord),
                    )
                  }
                  const costAfter = yield* KiloCostPropagation.childCost(sessions, nextSession.id)
                  yield* KiloCostPropagation.propagate(sessions, ctx.sessionID, ctx.messageID, costAfter - costBefore)
                }),
            ),
          ),
        }))

        return {
          title: params.description,
          metadata: {
            ...metadata,
            jobId: info.id,
          },
          output: withResumeNotice(backgroundOutput(nextSession.id)),
        }
      }

      const cancel = ops.cancel(nextSession.id)

      function onAbort() {
        runCancel.fork(cancel)
      }

      return yield* Effect.acquireUseRelease(
        Effect.gen(function* () {
          ctx.abort.addEventListener("abort", onAbort)
          // A live attempt must not read as `interrupted` in the durable record:
          // `exhaustedTasks` would call it stuck and the pool would claim no new
          // work beside it. The background path already marks `running`; this is
          // the same marker for the foreground path that the conductor resumes.
          if (workerItem && isolation) {
            yield* Effect.sync(() =>
              writeTaskRecord(isolation.parent.directory, workerItem, params.subagent_type, {
                state: "running",
                attempts: record?.attempts ?? 0,
              }),
            )
          }
          return yield* KiloCostPropagation.childCost(sessions, nextSession.id)
        }),
        () =>
          Effect.gen(function* () {
            const text = yield* runTaskGuarded()
            return {
              title: params.description,
              metadata,
              output: withResumeNotice(output(nextSession.id, text)),
            }
          }),
        (costBefore, exit) =>
          Effect.gen(function* () {
            // Durable outcome. An aborted attempt must be resumable, not lost:
            // the next task call for this directory decides with this record.
            if (workerItem && isolation) {
              // A parent abort (TUI restart, /stop) is not a failed attempt.
              const nextRecord = nextTaskRecord(Exit.isSuccess(exit), parentAbortExempts(ctx.abort.aborted, watchdogTripped), record)
              yield* Effect.sync(() =>
                writeTaskRecord(isolation.parent.directory, workerItem, params.subagent_type, nextRecord),
              )
            }
            if (Exit.hasInterrupts(exit)) yield* cancel
          }).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                ctx.abort.removeEventListener("abort", onAbort)
                const costAfter = yield* KiloCostPropagation.childCost(sessions, nextSession.id).pipe(
                  Effect.catchTag("NotFoundError", () => Effect.succeed(costBefore)),
                )
                yield* KiloCostPropagation.propagate(
                  sessions,
                  ctx.sessionID,
                  ctx.messageID,
                  costAfter - costBefore,
                ).pipe(Effect.catchTag("NotFoundError", () => Effect.void))
              }),
            ),
          ),
      )
    })

    // A resume names only a session. The worktree it already worked in is
    // recoverable from this process's lease registration first, then from the
    // durable item record — without it the resumed worker would run in the
    // trunk instance and write where the conductor did not put it, which is
    // exactly what a leased run refuses. A resume outside a run keeps the old
    // meaning: no directory means the parent's own workspace.
    const resumeDirectory = (sessionID: string, projectRoot: string): string | undefined => {
      const registered = WorkspaceLease.subagentDirectory(sessionID)
      if (registered) return registered
      return directoryForSession(projectRoot, sessionID)
    }

    // Run a subagent in another instance directory (an isolated task worktree).
    // The instance store supplies the InstanceRef that every InstanceState
    // consumer resolves its directory/session from, so the child's tools edit
    // the worktree while the parent stays in the human's workspace.
    const run = Effect.fn("TaskTool.execute")(function* (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
    ) {
      const parent = yield* InstanceState.context
      // The item records live under the repository root, which is also what the
      // workspace lease uses as its key — not necessarily the instance
      // directory when the project was opened in a subdirectory.
      const projectRoot = parent.worktree !== "/" ? parent.worktree : parent.directory
      const raw =
        params.directory?.trim() || (params.task_id ? resumeDirectory(params.task_id, projectRoot) : undefined)
      if (!raw) return yield* runIn(params, ctx)

      const directory = path.resolve(parent.directory, raw)
      // Symlinks are a trust boundary: a path that lexically lives inside the
      // project but resolves outside must be rejected.
      const canonical = (value: string) => {
        try {
          return realpathSync(value)
        } catch {
          return value
        }
      }
      const target = canonical(directory)
      // A non-git instance sets worktree to "/", which would match every path;
      // only the opened directory is authoritative there.
      const inside =
        AppFileSystem.contains(canonical(parent.directory), target) ||
        (parent.worktree !== "/" && AppFileSystem.contains(canonical(parent.worktree), target))
      if (!inside) {
        return yield* Effect.fail(new Error(`The subagent directory must be inside the project: ${directory}`))
      }
      if (Option.isNone(storeOption)) {
        return yield* Effect.fail(
          new Error("Isolated subagent directories are unavailable in this runtime (no instance store)."),
        )
      }
      const worktree: InstanceContext = { directory, worktree: parent.worktree, project: parent.project }
      return yield* storeOption.value.provide({ directory }, runIn(params, ctx, { parent, worktree }))
    })

    return {
      description: flags.experimentalBackgroundSubagents ? DESCRIPTION + BACKGROUND_DESCRIPTION : DESCRIPTION,
      parameters: Parameters,
      jsonSchema: flags.experimentalBackgroundSubagents ? undefined : ToolJsonSchema.fromSchema(BaseParameters),
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)
