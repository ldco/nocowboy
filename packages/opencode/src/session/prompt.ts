import path from "path"
import os from "os"
import fs from "fs/promises"
import { NoCowboySessionPrompt } from "@/nocowboy/session/prompt"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"
import * as MultiRunner from "@/nocowboy/roadmap/multi-runner"
import { NoCowboySessionMessageOrder } from "@/nocowboy/session/message-order"
import { NoCowboySessionPromptQueue } from "@/nocowboy/session/prompt-queue"
import { NoCowboySession } from "@/nocowboy/session"
import { commitBacklogImport, formatImportResult, importBacklog, regenerateRoadmapDocs } from "@/nocowboy/roadmap/backlog-import"
import { formatBacklogScope, parseBacklogImportRequest } from "@/nocowboy/roadmap/backlog-scope"
import { BACKLOG_IMPORT_REJECTION, consumeBacklogImportApproval } from "@/nocowboy/roadmap/backlog-import-guard"
import { commitWorkingTree } from "@/nocowboy/git/commit-clean" // nocowboy_change - one-click commit clean
import { Activity } from "@/nocowboy/session/activity" // nocowboy_change
import { IdleCompaction } from "@/nocowboy/session/idle-compaction" // nocowboy_change - idle compaction trigger
import { ToolBusy } from "@/nocowboy/session/tool-busy" // nocowboy_change - idle watchdog vs in-flight tools
import { ToolCancellation } from "@/nocowboy/session/tool-cancellation" // nocowboy_change - abort reaches running tools
import { ToolDeadline, ToolDeadlineError, isToolDeadlineError } from "@/nocowboy/session/tool-deadline" // nocowboy_change - per-tool wall-clock deadline
import { subagentStallTimeoutMs, toolHeartbeatIntervalMs, toolHeartbeatMaxMs } from "@/nocowboy/session/watchdog" // nocowboy_change
import { KiloCostPropagation } from "@/nocowboy/session/cost-propagation"
import { GoalService, isRestoredFromPreviousRun, restoredGoalNotice, roadmapParallel, type Goal } from "@/nocowboy/session/goal"
import { Autopilot, AUTO_CONTINUE_MAX } from "@/nocowboy/session/autopilot" // nocowboy_change - unattended autopilot continuation
import { hasBlockingEscalation, readOpenEscalations } from "@/nocowboy/session/open-escalations" // nocowboy_change - ADR-015 escalation dispatch
import {
  REPEATED_FINAL_LIMIT,
  collectProgress,
  evidenceText,
  repeatedFinals,
  sameProgress,
  wallClockExhausted,
  type ProgressSnapshot,
} from "@/nocowboy/session/goal-liveness" // nocowboy_change - measured liveness for an autonomous goal
import { createFileMetricsSink } from "@/nocowboy/roadmap/metrics"
import { BuildIdentity } from "@/nocowboy/build-identity" // nocowboy_change - stale-process hard stop
import { BackgroundProcess } from "@/nocowboy/background-process" // nocowboy_change - abort reaps background work
import { clearApproval, exhaustedTasks, hasApproval } from "@/nocowboy/roadmap/worker-session" // nocowboy_change - approved stage auto-finish, stuck-review gate
import * as TaskWorktree from "@/nocowboy/roadmap/task-worktree"
import { resumeState } from "@/nocowboy/roadmap/resume-state"
import * as AutoMerge from "@/nocowboy/roadmap/auto-merge" // nocowboy_change - APPROVED verdict auto-merges
import { roadmapMetadataFromConfig, roadmapPipelineFromConfig } from "@/nocowboy/roadmap/metadata" // nocowboy_change - ADR-018 trunk metadata contract + ADR-026 pipeline activation
import { createProjectBatchReviewGate } from "@/nocowboy/audit/batch-review/wiring" // nocowboy_change - ADR-027 cross-item gate on the boundary drain
import { semanticSettingsFromConfig } from "@/nocowboy/audit/semantic/live"
import * as ItemPipeline from "@/nocowboy/roadmap/item-pipeline" // nocowboy_change - per-item review/merge pipeline
import { normalizeStatus } from "@/nocowboy/roadmap/status"
import * as RoadmapAudit from "@/nocowboy/roadmap/audit"
import { resolveAuditMode } from "@/nocowboy/roadmap/audit-scope"
import * as FullAudit from "@/nocowboy/audit/full-report" // nocowboy_change - project audit report
import { archiveTerminalFeatures } from "@/nocowboy/roadmap/archive" // nocowboy_change - finish roadmap creates the finished archive
import { formatRoadmapHealth, readRoadmapHealth } from "@/nocowboy/roadmap/health" // nocowboy_change - preflight gate
import { NoCowboySessionProcessor } from "@/nocowboy/session/processor"
import { ACVerificationHook } from "@/nocowboy/task/ac-verification-hook"
import { StopHooks, STOP_HOOK_MAX } from "@/nocowboy/session/stop-hooks" // nocowboy_change - real turn-level stop continuation
import { CommandTimeout } from "@/nocowboy/command-timeout"
import { Suggestion } from "@/nocowboy/suggestion"
import { Question } from "@/question"
import {
  parseHandoffAny,
  classifyHandoffTarget,
  describeDroppedHandoff,
  hasRouteAttempt,
  hasRouteDirective,
  hubChainAction,
  hubEndedChain,
  hubActionAfterHop,
  finishedRole,
  routeCandidateLine,
  isTerminalRoute,
  pipelineDefault,
  classifyPipelineTransition,
  routeLoop,
  guardHandoff,
  renderRoutedTask,
  routedTurnRan,
  settleHop,
  stripRouteDirective,
  type HandoffStopReason,
} from "./router" // nocowboy_change - structured Handoff (+ legacy #route adapter, echo/identity guard)
import { TuiEvent } from "@/cli/cmd/tui/event" // nocowboy_change - a dropped handoff is surfaced as a toast
import { zod } from "@nocowboy/core/effect-zod"
import { withStatics } from "@nocowboy/core/schema"
import { SessionID, MessageID, PartID } from "./schema"
import * as Checkpoint from "./checkpoint"
import type { NotFoundError } from "@/storage/storage"
import { MessageV2 } from "./message-v2"
import * as Log from "@nocowboy/core/util/log"
import { SessionRevert } from "./revert"
import * as Session from "./session"
import { Agent } from "../agent/agent"
import { Provider } from "@/provider/provider"
import { ModelID, ProviderID } from "../provider/schema"
import { type Tool as AITool, tool, jsonSchema, type ToolExecutionOptions, asSchema, type ModelMessage } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { SessionCompaction } from "./compaction"
import { Bus } from "../bus"
import { ProviderTransform } from "@/provider/transform"
import { SystemPrompt } from "./system"
import { agentSwitchNotice } from "./identity"
import { Instruction } from "./instruction"
import { Plugin } from "../plugin"
import CODE_SWITCH from "../session/prompt/code-switch.txt"
import MAX_STEPS from "../session/prompt/max-steps.txt"
import { ToolRegistry } from "@/tool/registry"
import { ToolJsonSchema } from "@/tool/json-schema"
import { MCP } from "../mcp"
import { LSP } from "@/lsp/lsp"
import { isToolBlocked } from "@/nocowboy/blocked-tools"
import { ulid } from "ulid"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@nocowboy/core/cross-spawn-spawner"
import * as Stream from "effect/Stream"
import { Command } from "../command"
import { pathToFileURL, fileURLToPath } from "url"
import { Config } from "@/config/config"
import { ConfigMarkdown } from "@/config/markdown"
import { SessionSummary } from "./summary"
import { NamedError } from "@nocowboy/core/util/error"
import { SessionProcessor } from "./processor"
import { Tool } from "@/tool/tool"
import { Permission } from "@/permission"
import { SessionStatus } from "./status"
import { LLM } from "./llm"
import { Shell } from "@/shell/shell"
import { ShellID } from "@/tool/shell/id"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { Truncate } from "@/tool/truncate"
import { Image } from "@/image/image"
import { decodeDataUrl } from "@/util/data-url"
import { Cause, Duration, Effect, Exit, Fiber, Latch, Layer, Option, Scope, Context, Schema, Types } from "effect"
import * as EffectLogger from "@nocowboy/core/effect/logger"
import { InstanceState } from "@/effect/instance-state"
import { TaskTool, type TaskPromptOps } from "@/tool/task"
import { SessionRunState } from "./run-state"
import { LiveRuns } from "./live-runs" // nocowboy_change - settle parts of a wedged run
import { EffectBridge } from "@/effect/bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2 } from "@nocowboy/core/event"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionEvent } from "@nocowboy/core/session-event"
import { ModelV2 } from "@nocowboy/core/model"
import { ProviderV2 } from "@nocowboy/core/provider"
import { AgentAttachment, FileAttachment, ReferenceAttachment, Source } from "@nocowboy/core/session-prompt"
import { Reference } from "@/reference/reference"
import * as DateTime from "effect/DateTime"
import { eq } from "@/storage/db"
import { MemoryGuard } from "@/nocowboy/memory-guard"
import { MemoryAdmission } from "@/nocowboy/session/memory-admission" // nocowboy_change - ADR-013 no-kill admission
import { describeMemory } from "@/nocowboy/budget" // nocowboy_change - admission notice text
import * as Database from "@/storage/db"
import { SessionTable } from "./session.sql"


/** Metrics sink for the active roadmap run, or undefined outside one. */
function roadmapMetrics(root: string, goal: Goal | undefined) {
  const runId = Autopilot.metricsRunId(goal)
  return runId ? createFileMetricsSink({ root, run: runId }) : undefined
}

;(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false

const decodeMessageInfo = Schema.decodeUnknownExit(MessageV2.Info)
const decodeMessagePart = Schema.decodeUnknownExit(MessageV2.Part)

const STRUCTURED_OUTPUT_DESCRIPTION = `Use this tool to return your final response in the requested structured format.

IMPORTANT:
- You MUST call this tool exactly once at the end of your response
- The input must be valid JSON matching the required schema
- Complete all necessary research and tool calls BEFORE calling this tool
- This tool provides your final answer - no further actions are taken after calling it`

const STRUCTURED_OUTPUT_SYSTEM_PROMPT = `IMPORTANT: The user has requested structured output. You MUST use the StructuredOutput tool to provide your final response. Do NOT respond with plain text - you MUST call the StructuredOutput tool with your answer formatted according to the schema.`

export const shouldAskPlanFollowup = NoCowboySessionPrompt.shouldAskPlanFollowup

const REQUEST_PRUNE_BYTES = 1_250_000

// `#route: <agent>` switches the session to another primary agent. The
// architect → planner → worker → reviewer → auto chain is a sequence of such
// directives, so one user prompt may run several routed turns. The cap keeps a
// routing loop (auto → worker → auto → …) from spinning forever.
const MAX_ROUTE_HOPS = 8

/**
 * The history a routed turn sees. A handoff directive is a control line, not
 * content: a target agent that receives it as history can copy it verbatim and
 * the copy is then re-parsed as a new directive (the production echo bug).
 * Strip the directive lines from assistant history, keep the body as context.
 */
function stripHandoffHistory(msgs: MessageV2.WithParts[]): MessageV2.WithParts[] {
  return msgs.map((msg) => {
    if (msg.info.role !== "assistant") return msg
    const parts = msg.parts
      .map((part) => (part.type === "text" ? { ...part, text: stripRouteDirective(part.text) } : part))
      .filter((part) => part.type !== "text" || part.text.trim().length > 0)
    return { ...msg, parts }
  })
}

/**
 * The text parts of one assistant message, joined the way the hop loop reads a
 * directive out of it.
 */
function assistantText(msg: MessageV2.WithParts): string {
  return msg.parts
    .filter((p): p is MessageV2.TextPart => p.type === "text")
    .map((p) => p.text)
    .join("\n")
}

/**
 * The assistant message of the CURRENT turn that carries a handoff directive.
 *
 * The loop returns only its LAST assistant message, but a directive may be
 * written in an earlier step of the same turn — before the tool result that
 * produced the final text. Reading only the last message lost that handoff
 * silently. Every assistant step of a turn shares `parentID` with the user
 * message that started it, so the turn is the set of assistant messages under
 * `anchor`; scan it newest-first and take the first one that parses as a
 * handoff.
 */
function handoffSourceOf(msgs: MessageV2.WithParts[], anchor: MessageID): MessageV2.WithParts | undefined {
  const steps = msgs.filter((msg) => msg.info.role === "assistant" && msg.info.parentID === anchor)
  for (let i = steps.length - 1; i >= 0; i--) {
    if (parseHandoffAny(assistantText(steps[i]))) return steps[i]
  }
  return undefined
}

const log = Log.create({ service: "session.prompt" })
// Every handoff decision gets its own INFO line: a routed task that never
// reached its target used to leave no trace at all, so the incident was
// undiagnosable. Verdicts (accept / drop:<why> / ran) and stop reasons (echo,
// consumed, no-work, cancelled, preempted, hop-limit) are recorded here.
const handoffLog = Log.create({ service: "handoff" })
const toolLog = Log.create({ service: "tool-runtime" }) // nocowboy_change - tool lifecycle trace
const elog = EffectLogger.create({ service: "session.prompt" })

// Used to tell a goal restored from disk (created by an earlier process) apart
// from one set in this run, so the user is warned exactly once.
const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000)
const restoredGoalNotified = new Set<SessionID>()

type ReferencePromptMetadata = {
  name: string
  kind: "local" | "git" | "invalid"
  path?: string
  repository?: string
  branch?: string
  target?: string
  targetPath?: string
  problem?: string
  source: { value: string; start: number; end: number }
}

function stringField(record: Record<string, unknown>, key: string) {
  return typeof record[key] === "string" ? record[key] : undefined
}

function referencePromptMetadata(input: unknown): ReferencePromptMetadata | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return
  const record = input as Record<string, unknown>
  const name = stringField(record, "name")
  const kind = stringField(record, "kind")
  if (!name || (kind !== "local" && kind !== "git" && kind !== "invalid")) return
  if (!record.source || typeof record.source !== "object" || Array.isArray(record.source)) return
  const source = record.source as Record<string, unknown>
  const value = stringField(source, "value")
  if (!value || typeof source.start !== "number" || typeof source.end !== "number") return
  return {
    name,
    kind,
    path: stringField(record, "path"),
    repository: stringField(record, "repository"),
    branch: stringField(record, "branch"),
    target: stringField(record, "target"),
    targetPath: stringField(record, "targetPath"),
    problem: stringField(record, "problem"),
    source: { value, start: source.start, end: source.end },
  }
}

function referenceTextPart(input: {
  reference: Reference.Resolved
  source: ReferencePromptMetadata["source"]
  target?: string
  targetPath?: string
  problem?: string
}): MessageV2.TextPartInput {
  const metadata: ReferencePromptMetadata = {
    name: input.reference.name,
    kind: input.reference.kind,
    ...(input.reference.kind === "invalid"
      ? { repository: input.reference.repository }
      : { path: input.reference.path }),
    ...(input.reference.kind === "git"
      ? { repository: input.reference.repository, branch: input.reference.branch }
      : {}),
    ...(input.target === undefined ? {} : { target: input.target }),
    ...(input.targetPath ? { targetPath: input.targetPath } : {}),
    problem: input.problem ?? (input.reference.kind === "invalid" ? input.reference.message : undefined),
    source: input.source,
  }
  const label = metadata.target === undefined ? `@${metadata.name}` : `@${metadata.name}/${metadata.target}`
  return {
    type: "text",
    synthetic: true,
    text: [
      `Referenced configured reference ${label}.`,
      ...(metadata.kind === "local" ? ["Kind: local directory"] : []),
      ...(metadata.kind === "git" ? ["Kind: git repository"] : []),
      ...(metadata.repository ? [`Repository: ${metadata.repository}`] : []),
      ...(metadata.branch ? [`Branch/ref: ${metadata.branch}`] : []),
      ...(metadata.path ? [`Reference root: ${metadata.path}`] : []),
      ...(metadata.targetPath ? [`Resolved path: ${metadata.targetPath}`] : []),
      ...(metadata.problem
        ? [`Problem: ${metadata.problem}`]
        : [
            "For targeted context, inspect the reference path directly with Read, Glob, and Grep. For broader research, call the task tool with subagent scout and include this reference path.",
          ]),
    ].join("\n"),
    metadata: { reference: metadata },
  }
}

export interface Interface {
  readonly cancel: (sessionID: SessionID) => Effect.Effect<void>
  readonly prompt: (input: PromptInput) => Effect.Effect<MessageV2.WithParts, Image.Error>
  readonly loop: (input: LoopInput) => Effect.Effect<MessageV2.WithParts>
  readonly shell: (input: ShellInput) => Effect.Effect<MessageV2.WithParts, Session.BusyError>
  readonly command: (input: CommandInput) => Effect.Effect<MessageV2.WithParts, Image.Error>
  readonly resolvePromptParts: (template: string) => Effect.Effect<PromptInput["parts"]>
}

export class Service extends Context.Service<Service, Interface>()("@nocowboy/SessionPrompt") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const status = yield* SessionStatus.Service
    const sessions = yield* Session.Service
    const agents = yield* Agent.Service
    const provider = yield* Provider.Service
    const processor = yield* SessionProcessor.Service
    const compaction = yield* SessionCompaction.Service
    const plugin = yield* Plugin.Service
    const commands = yield* Command.Service
    const config = yield* Config.Service
    const permission = yield* Permission.Service
    const question = yield* Question.Service
    const fsys = yield* AppFileSystem.Service
    const mcp = yield* MCP.Service
    const lsp = yield* LSP.Service
    const registry = yield* ToolRegistry.Service
    const truncate = yield* Truncate.Service
    const image = yield* Image.Service
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const scope = yield* Scope.Scope
    const instruction = yield* Instruction.Service
    const state = yield* SessionRunState.Service
    const revert = yield* SessionRevert.Service
    const summary = yield* SessionSummary.Service
    const sys = yield* SystemPrompt.Service
    const llm = yield* LLM.Service
    const references = yield* Reference.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const activity = yield* Activity.Service // nocowboy_change
    const runner = Effect.fn("SessionPrompt.runner")(function* () {
      return yield* EffectBridge.make()
    })
    const ops = Effect.fn("SessionPrompt.ops")(function* () {
      return {
        cancel: (sessionID: SessionID) => cancel(sessionID),
        resolvePromptParts: (template: string) => resolvePromptParts(template),
        prompt: (input: PromptInput) => prompt(input).pipe(Effect.catch(Effect.die)),
        loop: (input: LoopInput) => loop(input).pipe(Effect.orDie),
      } satisfies TaskPromptOps
    })

    const cancel = Effect.fn("SessionPrompt.cancel")(function* (sessionID: SessionID) {
      yield* elog.info("cancel", { sessionID })
      yield* NoCowboySessionPromptQueue.cancel(sessionID)
      NoCowboySessionPrompt.abortPlanFollowup(sessionID)
      // Reach the tool layer before anything that can block. The tool wrapper
      // finalizes a cancelled call as completed (truncated output), so this
      // does not turn an interrupted bash command into an error.
      ToolCancellation.abort(sessionID)
      // Esc must stop the work the turn started, not only the model call.
      // Background processes owned by this session were surviving the abort and
      // showing up as ghosts. Fire-and-forget: the recursive tree kill runs
      // SIGTERM -> 750ms -> SIGKILL while the abort response returns at once.
      void BackgroundProcess.stopSession(sessionID).catch((err) =>
        log.warn("failed to stop session background processes", { sessionID, err }),
      )
      // The cancellation is bounded: the HTTP abort endpoint must always answer.
      // A runner wedged in an uninterruptible JS promise cannot be interrupted,
      // so after the deadline we sever its registration and settle the parts.
      // Without this, the second ESC press looked like a no-op: the request hung
      // forever while the TUI had already reset its "press again" state.
      const cancelled = yield* state.cancel(sessionID).pipe(
        Effect.timeoutOption("3 seconds"),
        Effect.catchCause((cause) => {
          return Effect.logWarning("session cancel failed", { sessionID, cause }).pipe(Effect.as(Option.none()))
        }),
      )
      if (Option.isNone(cancelled)) {
        yield* Effect.logWarning("session cancel timed out; forcing the session idle", { sessionID })
        LiveRuns.unregister(sessionID)
        ToolCancellation.abort(sessionID)
        yield* status.set(sessionID, { type: "idle" })
      }
      // A tool runs in its own fiber. The abort signal stops it, but the
      // processor may already be gone by the time its result is written, so the
      // persisted part can stay `running` and the TUI then shows a frozen
      // spinner forever (also across a GUI restart). Settle it now and emit the
      // part event so the open transcript updates without a reload.
      yield* sessions.settleInterrupted({ sessionID }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("failed to settle interrupted parts", { sessionID, cause })),
      )
    })

    const resolvePromptParts = Effect.fn("SessionPrompt.resolvePromptParts")(function* (template: string) {
      const ctx = yield* InstanceState.context
      const parts: Types.DeepMutable<PromptInput["parts"]> = [{ type: "text", text: template }]
      const files = ConfigMarkdown.files(template)
      const seen = new Set<string>()
      const mentionSource = (match: RegExpMatchArray) => {
        const start = match.index ?? 0
        return { value: match[0], start, end: start + match[0].length }
      }
      yield* Effect.forEach(
        files,
        Effect.fnUntraced(function* (match) {
          const name = match[1]
          if (!name) return
          if (seen.has(name)) return
          seen.add(name)

          const slash = name.indexOf("/")
          const alias = slash === -1 ? name : name.slice(0, slash)
          const reference = yield* references.get(alias)
          if (reference) {
            const source = mentionSource(match)
            if (reference.kind === "invalid") {
              parts.push(
                referenceTextPart({ reference, source, target: slash === -1 ? undefined : name.slice(slash + 1) }),
              )
              return
            }

            yield* references.ensure(reference.path)
            if (slash === -1) {
              parts.push(referenceTextPart({ reference, source }))
              return
            }

            const target = name.slice(slash + 1)
            const targetPath = path.resolve(reference.path, target)
            if (!AppFileSystem.contains(reference.path, targetPath)) {
              parts.push(
                referenceTextPart({
                  reference,
                  source,
                  target,
                  targetPath,
                  problem: `Path escapes configured reference @${alias}: ${target}`,
                }),
              )
              return
            }

            const info = yield* fsys.stat(targetPath).pipe(Effect.option)
            if (Option.isNone(info)) {
              parts.push(
                referenceTextPart({
                  reference,
                  source,
                  target,
                  targetPath,
                  problem: `Path does not exist inside configured reference @${alias}: ${target}`,
                }),
              )
              return
            }

            parts.push({
              type: "file",
              url: pathToFileURL(targetPath).href,
              filename: name,
              mime: info.value.type === "Directory" ? "application/x-directory" : "text/plain",
            })
            return
          }

          const filepath = name.startsWith("~/")
            ? path.join(os.homedir(), name.slice(2))
            : path.resolve(ctx.worktree, name)

          const info = yield* fsys.stat(filepath).pipe(Effect.option)
          if (Option.isNone(info)) {
            const found = yield* agents.get(name)
            if (found) parts.push({ type: "agent", name: found.name })
            return
          }
          const stat = info.value
          parts.push({
            type: "file",
            url: pathToFileURL(filepath).href,
            filename: name,
            mime: stat.type === "Directory" ? "application/x-directory" : "text/plain",
          })
        }),
        { concurrency: "unbounded", discard: true },
      )
      return parts
    })

    const title = Effect.fn("SessionPrompt.ensureTitle")(function* (input: {
      session: Session.Info
      history: MessageV2.WithParts[]
      providerID: ProviderID
      modelID: ModelID
    }) {
      if (input.session.parentID) return
      if (!Session.isDefaultTitle(input.session.title)) return

      const real = (m: MessageV2.WithParts) =>
        m.info.role === "user" && !m.parts.every((p) => "synthetic" in p && p.synthetic)
      const idx = input.history.findIndex(real)
      if (idx === -1) return
      if (input.history.filter(real).length !== 1) return

      const context = input.history.slice(0, idx + 1)
      const firstUser = context[idx]
      if (!firstUser || firstUser.info.role !== "user") return
      const firstInfo = firstUser.info

      const subtasks = firstUser.parts.filter((p): p is MessageV2.SubtaskPart => p.type === "subtask")
      const onlySubtasks = subtasks.length > 0 && firstUser.parts.every((p) => p.type === "subtask")

      const ag = yield* agents.get("title")
      if (!ag) return
      const mdl = ag.model
        ? yield* provider.getModel(ag.model.providerID, ag.model.modelID)
        : ((yield* provider.getSmallModel(input.providerID)) ??
          (yield* provider.getModel(input.providerID, input.modelID)))
      const msgs = onlySubtasks
        ? [{ role: "user" as const, content: subtasks.map((p) => p.prompt).join("\n") }]
        : yield* MessageV2.toModelMessagesEffect(context, mdl)
      const text = yield* llm
        .stream({
          agent: ag,
          user: firstInfo,
          system: [],
          small: true,
          tools: {},
          model: mdl,
          sessionID: NoCowboySessionPrompt.titleID(input.session.id),
          retries: 2,
          messages: [{ role: "user", content: "Generate a title for this conversation:\n" }, ...msgs],
        })
        .pipe(
          Stream.filter((e): e is Extract<LLM.Event, { type: "text-delta" }> => e.type === "text-delta"),
          Stream.map((e) => e.text),
          Stream.mkString,
          Effect.orDie,
        )
      const cleaned = text
        .replace(/<think>[\s\S]*?<\/think>\s*/g, "")
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.length > 0)
      if (!cleaned) return
      const t = cleaned.length > 100 ? cleaned.substring(0, 97) + "..." : cleaned
      yield* sessions
        .setTitle({ sessionID: input.session.id, title: t })
        .pipe(Effect.catchCause((cause) => elog.error("failed to generate title", { error: Cause.squash(cause) })))
    })

    const insertReminders = Effect.fn("SessionPrompt.insertReminders")(function* (input: {
      messages: MessageV2.WithParts[]
      agent: Agent.Info
      session: Session.Info
    }) {
      const userMessage = input.messages.findLast((msg) => msg.info.role === "user")
      if (!userMessage) return input.messages

      // No-op unless the active agent is plan-like.
      yield* Effect.promise(() =>
        NoCowboySessionPrompt.insertPlanReminders({
          agent: input.agent,
          session: input.session,
          userMessage,
          messages: input.messages,
        }),
      )
      // Upstream plan mode feature removed — replaced by the planner agent.
      return input.messages
    })

      // nocowboy_change — keep the session heartbeat fresh while a tool call is
      // in flight. A running tool emits no stream events, so without this a
      // legitimately long tool (e.g. a shell command with a large timeout, or an
      // MCP tool, or the merge queue running a feature's verify directives)
      // would be mistaken for a stalled subagent and cancelled. ADR-027: the
      // keep-alive is bounded by the TOOL'S OWN deadline, not the stall window —
      // a tool actively executing is progress, and its deadline (ToolDeadline)
      // is the runaway bound. Interactive tools keep the stall window.
      const withToolHeartbeat = (sessionID: SessionID, tool: string) => <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const cfg = yield* config.get()
          const stallMs = subagentStallTimeoutMs({ flags, config: cfg })
          const intervalMs = toolHeartbeatIntervalMs(stallMs)
          if (intervalMs <= 0) return yield* effect
          return yield* Effect.raceFirst(
            effect,
            Activity.keepAlive(activity, sessionID, {
              intervalMs,
              maxMs: toolHeartbeatMaxMs({ tool, stallMs, sources: cfg }),
              // Refresh the bounded busy lease: a tool that stops heartbeating
              // must trip the watchdog instead of suppressing it forever.
              onTick: () => ToolBusy.touch(sessionID),
            }),
          )
        })

      const resolveTools = Effect.fn("SessionPrompt.resolveTools")(function* (input: {
      agent: Agent.Info
      model: Provider.Model
      session: Session.Info
      tools?: Record<string, boolean>
      processor: Pick<SessionProcessor.Handle, "message" | "updateToolCall" | "completeToolCall">
      bypassAgentCheck: boolean
      messages: MessageV2.WithParts[]
    }) {
      using _ = log.time("resolveTools")
      const tools: Record<string, AITool> = {}
      const run = yield* runner()
      const promptOps = yield* ops()

      const context = (
        args: any,
        options: ToolExecutionOptions,
        abort: AbortSignal = options.abortSignal!,
      ): Tool.Context => ({
        sessionID: input.session.id,
        abort,
        messageID: input.processor.message.id,
        callID: options.toolCallId,
        extra: { model: input.model, bypassAgentCheck: input.bypassAgentCheck, promptOps },
        agent: input.agent.name,
        messages: input.messages,
        metadata: (val) =>
          Effect.gen(function* () {
            const updated = yield* input.processor.updateToolCall(options.toolCallId, (match) => {
              if (!["running", "pending"].includes(match.state.status)) return match
              // Streaming tools update metadata many times per second. Keep the
              // original start time and title so the UI timer does not restart on
              // every chunk and a later event cannot erase the title.
              const previous = match.state
              const start = previous.status === "running" ? previous.time.start : Date.now()
              return {
                ...match,
                state: {
                  ...previous,
                  title: val.title ?? (previous.status === "running" ? previous.title : undefined),
                  metadata: val.metadata ?? (previous.status === "running" ? previous.metadata : undefined),
                  status: "running",
                  input: args,
                  time: { start },
                },
              }
            })
            // v2 event system: without this the debug session view only saw a
            // tool once at `called` and once at `success`, so a live merge or
            // commit rendered as a frozen gear row for its whole duration.
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Tool.Progress, {
                sessionID: input.session.id,
                callID: options.toolCallId,
                structured: val.metadata ?? {},
                content: [],
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            return updated
          }),
        ask: (req) =>
          NoCowboySessionPrompt.askPermission({
            permission,
            agents,
            sessions,
            agent: input.agent,
            session: input.session,
            request: {
              ...req,
              sessionID: input.session.id,
              tool: { messageID: input.processor.message.id, callID: options.toolCallId },
            },
          }).pipe(Effect.orDie),
      })

      // nocowboy_change — every effectful tool runs under a hard deadline and
      // persists a typed `timed_out` part. The incident's 67-minute `running`
      // tool had no upper bound anywhere in the tool layer.
      const markTimedOut = (options: ToolExecutionOptions, error: unknown) =>
        input.processor.updateToolCall(options.toolCallId, (match) => {
          if (match.state.status !== "running") return match
          const end = Date.now()
          return {
            ...match,
            state: {
              status: "timed_out",
              input: match.state.input,
              error: error instanceof Error ? error.message : String(error),
              timeoutMs: error instanceof ToolDeadlineError ? error.timeoutMs : undefined,
              metadata: match.state.metadata,
              time: { start: match.state.time.start, end },
            },
          }
        })

      const runWithDeadline = <A, E, R>(
        tool: string,
        args: any,
        options: ToolExecutionOptions,
        body: (ctx: Tool.Context) => Effect.Effect<A, E, R>,
        // A direct session-level cancel (ESC / orphan sweep). The tool layer
        // must see it even when the turn fiber is stuck in an uninterruptible
        // region, so it is merged with the AI SDK's own abort signal here.
        cancellation?: AbortSignal,
      ): Effect.Effect<A, E | ToolDeadlineError, R> =>
        Effect.gen(function* () {
          const cfg = yield* config.get()
          const timeoutMs = ToolDeadline.resolveTimeout(tool, cfg)
          const controller = new AbortController()
          const signals = [options.abortSignal, controller.signal, cancellation].filter(
            (item): item is AbortSignal => item !== undefined,
          )
          const signal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals)
          const ctx = context(args, options, signal)
          // ADR-017: the checkpoint lands before the tool runs. A process death
          // between here and the exit handler leaves a `started` row, which is
          // the resume point recovery reads instead of a generic interruption.
          Checkpoint.start({
            id: options.toolCallId,
            sessionID: ctx.sessionID,
            messageID: input.processor.message.id,
            partID: options.toolCallId as PartID,
            tool,
            args,
          })
          const startedAt = Date.now()
          // The deadline aborts the tool, and a well-behaved tool may fail its
          // own effect at the same instant. Remember the deadline so that race
          // is still persisted as `timed_out`, never as a generic tool error.
          let expired: ToolDeadlineError | undefined
          toolLog.info(
            "tool start",
            ToolDeadline.lifecycle({
              phase: "start",
              tool,
              sessionID: ctx.sessionID,
              callID: options.toolCallId,
              startedAt,
              timeoutMs,
            }),
          )
          return yield* ToolDeadline.run({
            tool,
            timeoutMs,
            effect: body(ctx),
            onExpire: (error) => {
              expired = error
              controller.abort(error)
            },
          }).pipe(
            Effect.catchCause((cause) => {
              // One place decides the persisted state. `expired` wins the race
              // even when the tool's own abort rejection arrives first.
              const failure = Cause.squash(cause)
              const deadline = expired ?? (isToolDeadlineError(failure) ? failure : undefined)
              if (!deadline) return Effect.failCause(cause)
              return markTimedOut(options, deadline).pipe(Effect.andThen(Effect.fail(deadline)))
            }),
            Effect.onExit((exit) =>
              Effect.sync(() => {
                // Every exit but a process death reaches here: the call is no
                // longer an orphan. `started` rows that remain are evidence of a
                // kill between start and this handler.
                Checkpoint.finish(options.toolCallId)
                const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
                const timedOut = expired !== undefined || isToolDeadlineError(failure)
                toolLog.info(
                  timedOut ? "tool timeout" : "tool end",
                  ToolDeadline.lifecycle({
                    phase: timedOut ? "timeout" : "end",
                    tool,
                    sessionID: ctx.sessionID,
                    callID: options.toolCallId,
                    startedAt,
                    durationMs: Date.now() - startedAt,
                    timeoutMs,
                    ok: Exit.isSuccess(exit),
                    ...(timedOut
                      ? { error: expired?.message ?? (failure instanceof Error ? failure.message : String(failure)) }
                      : failure
                        ? { error: failure instanceof Error ? failure.message : String(failure) }
                        : {}),
                  }),
                )
              }),
            ),
          )
        })

      for (const item of yield* registry.tools({
        modelID: ModelID.make(input.model.api.id),
        providerID: input.model.providerID,
        agent: input.agent,
      })) {
        // PreToolUse block check: registered blockers can prevent tools from
        // being available to the model. Currently blocks nutausik_task_done.
        const blockResult: any = yield* Effect.promise(() => isToolBlocked(item.id))
        if (blockResult.blocked) continue
        const schema = ProviderTransform.schema(input.model, ToolJsonSchema.fromTool(item))
        tools[item.id] = tool({
          description: item.description,
          inputSchema: jsonSchema(schema),
          execute(args, options) {
            // nocowboy_change - mark the session busy for the tool's lifetime so the idle watchdog
            // does not abort a turn that is legitimately waiting (question/permission). The lease
            // is bounded and refreshed by the heartbeat, so a hung tool cannot shield itself.
            ToolBusy.enter(input.session.id)
            // Register a cancellation signal for this call: a session abort must
            // reach the tool even while the turn fiber cannot be interrupted.
            const cancellation = ToolCancellation.register(input.session.id)
            return run.promise(
              runWithDeadline(
                item.id,
                args,
                options,
                (ctx) =>
                  Effect.gen(function* () {
                    yield* plugin.trigger(
                      "tool.execute.before",
                      { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID },
                      { args },
                    )
                    const result = yield* item.execute(args, ctx)
                    const output = {
                      ...result,
                      attachments: result.attachments?.map((attachment) => ({
                        ...attachment,
                        id: PartID.ascending(),
                        sessionID: ctx.sessionID,
                        messageID: input.processor.message.id,
                      })),
                    }
                    yield* plugin.trigger(
                      "tool.execute.after",
                      { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID, args },
                      output,
                    )
                    // A session-level cancel (ESC / orphan sweep) aborts the
                    // tool through `cancellation`, which may win the race
                    // against the AI SDK signal. Both are authoritative: a
                    // cancelled tool must still persist its final output
                    // (truncated bash output) instead of becoming an error.
                    if (options.abortSignal?.aborted || cancellation.signal.aborted) {
                      yield* input.processor.completeToolCall(options.toolCallId, output)
                    }
                    return output
                  }),
                cancellation.signal,
              ).pipe(
                withToolHeartbeat(input.session.id, item.id),
                Effect.ensuring(
                  Effect.sync(() => {
                    cancellation.release()
                    ToolBusy.leave(input.session.id)
                  }),
                ), // nocowboy_change
              ),
            )
          },
        })
      }

      for (const [key, item] of Object.entries(yield* mcp.tools())) {
        const execute = item.execute
        if (!execute) continue

        const schema = yield* Effect.promise(() => Promise.resolve(asSchema(item.inputSchema).jsonSchema))
        const transformed = ProviderTransform.schema(input.model, schema)
        item.inputSchema = jsonSchema(transformed)
        item.execute = (args, opts) => {
          // nocowboy_change - same busy marking as the built-in tools above
          ToolBusy.enter(input.session.id)
          const cancellation = ToolCancellation.register(input.session.id)
          return run.promise(
            runWithDeadline(key, args, opts, (ctx) =>
              Effect.gen(function* () {
              yield* plugin.trigger(
                "tool.execute.before",
                { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId },
                { args },
              )
              const result: Awaited<ReturnType<NonNullable<typeof execute>>> = yield* Effect.gen(function* () {
                yield* ctx.ask({ permission: key, metadata: {}, patterns: ["*"], always: ["*"] })
                // An MCP call is a network round-trip to an external process.
                // `Effect.promise` made it uninterruptible, so ESC could not stop
                // a hung server; `Effect.tryPromise` lets the tool fiber die and
                // the abort signal cancels the SDK request.
                return yield* Effect.tryPromise(() => execute(args, { ...opts, abortSignal: ctx.abort }))
              }).pipe(
                Effect.withSpan("Tool.execute", {
                  attributes: {
                    "tool.name": key,
                    "tool.call_id": opts.toolCallId,
                    "session.id": ctx.sessionID,
                    "message.id": input.processor.message.id,
                  },
                }),
              )
              yield* plugin.trigger(
                "tool.execute.after",
                { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId, args },
                result,
              )

              const textParts: string[] = []
              const attachments: Omit<MessageV2.FilePart, "id" | "sessionID" | "messageID">[] = []
              for (const contentItem of result.content) {
                if (contentItem.type === "text") textParts.push(contentItem.text)
                else if (contentItem.type === "image") {
                  attachments.push({
                    type: "file",
                    mime: contentItem.mimeType,
                    url: `data:${contentItem.mimeType};base64,${contentItem.data}`,
                  })
                } else if (contentItem.type === "resource") {
                  const { resource } = contentItem
                  if (resource.text) textParts.push(resource.text)
                  if (resource.blob) {
                    attachments.push({
                      type: "file",
                      mime: resource.mimeType ?? "application/octet-stream",
                      url: `data:${resource.mimeType ?? "application/octet-stream"};base64,${resource.blob}`,
                      filename: resource.uri,
                    })
                  }
                }
              }

              const truncated = yield* truncate.output(textParts.join("\n\n"), {}, input.agent)
              const metadata = {
                ...result.metadata,
                truncated: truncated.truncated,
                ...(truncated.truncated && { outputPath: truncated.outputPath }),
              }

              const output = {
                title: "",
                metadata,
                output: truncated.content,
                attachments: attachments.map((attachment) => ({
                  ...attachment,
                  id: PartID.ascending(),
                  sessionID: ctx.sessionID,
                  messageID: input.processor.message.id,
                })),
                content: result.content,
              }
              if (opts.abortSignal?.aborted) {
                yield* input.processor.completeToolCall(opts.toolCallId, output)
              }
              return output
              }),
              cancellation.signal,
            ).pipe(
              withToolHeartbeat(input.session.id, key),
              Effect.ensuring(
                Effect.sync(() => {
                  cancellation.release()
                  ToolBusy.leave(input.session.id)
                }),
              ), // nocowboy_change
            ),
          )
        }
        tools[key] = item
      }

      return tools
    })

    const handleSubtask = Effect.fn("SessionPrompt.handleSubtask")(function* (input: {
      task: MessageV2.SubtaskPart
      model: Provider.Model
      lastUser: MessageV2.User
      sessionID: SessionID
      session: Session.Info
      msgs: MessageV2.WithParts[]
    }) {
      const { task, model, lastUser, sessionID, session, msgs } = input
      const ctx = yield* InstanceState.context
      const promptOps = yield* ops()
      const { task: taskTool } = yield* registry.named()
      const taskModel = task.model ? yield* getModel(task.model.providerID, task.model.modelID, sessionID) : model
      const assistantMessage: MessageV2.Assistant = yield* sessions.updateMessage({
        id: MessageID.ascending(),
        role: "assistant",
        parentID: lastUser.id,
        sessionID,
        mode: task.agent,
        agent: task.agent,
        variant: lastUser.model.variant,
        path: { cwd: ctx.directory, root: ctx.worktree },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: taskModel.id,
        providerID: taskModel.providerID,
        time: { created: Date.now() },
      })
      let part: MessageV2.ToolPart = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: assistantMessage.id,
        sessionID: assistantMessage.sessionID,
        type: "tool",
        callID: ulid(),
        tool: TaskTool.id,
        state: {
          status: "running",
          input: {
            prompt: task.prompt,
            description: task.description,
            subagent_type: task.agent,
            command: task.command,
          },
          time: { start: Date.now() },
        },
      })
      const taskArgs = {
        prompt: task.prompt,
        description: task.description,
        subagent_type: task.agent,
        command: task.command,
      }
      yield* plugin.trigger(
        "tool.execute.before",
        { tool: TaskTool.id, sessionID, callID: part.id },
        { args: taskArgs },
      )

      const taskAgent = yield* agents.get(task.agent)
      if (!taskAgent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${task.agent}".${hint}` })
        yield* bus.publish(Session.Event.Error, { sessionID, error: error.toObject() })
        throw error
      }

      let error: Error | undefined
      const taskAbort = new AbortController()
      const childID = () => {
        const meta = part.state.status !== "pending" ? part.state.metadata : undefined
        return (meta as { sessionId?: string } | undefined)?.sessionId
      }
      const result = yield* taskTool
        .execute(taskArgs, {
          agent: task.agent,
          messageID: assistantMessage.id,
          sessionID,
          abort: taskAbort.signal,
          callID: part.callID,
          extra: { bypassAgentCheck: true, promptOps },
          messages: msgs,
          metadata: (val: { title?: string; metadata?: Record<string, any> }) =>
            Effect.gen(function* () {
              part = yield* sessions.updatePart({
                ...part,
                type: "tool",
                state: { ...part.state, ...val },
              } satisfies MessageV2.ToolPart)
            }),
          ask: (req: any) =>
            NoCowboySessionPrompt.askPermission({
              permission,
              agents,
              sessions,
              agent: taskAgent,
              session,
              request: {
                ...req,
                sessionID,
              },
            }).pipe(Effect.orDie),
        })
        .pipe(
          Effect.catchCause((cause) => {
            const defect = Cause.squash(cause)
            error = defect instanceof Error ? defect : new Error(String(defect))
            log.error("subtask execution failed", { error, agent: task.agent, description: task.description })
            return Effect.void
          }),
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              taskAbort.abort()
              assistantMessage.finish = "tool-calls"
              assistantMessage.time.completed = Date.now()
              const cid = childID()
              if (cid) {
                assistantMessage.cost = yield* KiloCostPropagation.childCost(sessions, SessionID.make(cid))
              }
              yield* sessions.updateMessage(assistantMessage)
              if (part.state.status === "running") {
                yield* sessions.updatePart({
                  ...part,
                  state: {
                    status: "error",
                    error: "Cancelled",
                    time: { start: part.state.time.start, end: Date.now() },
                    metadata: part.state.metadata,
                    input: part.state.input,
                  },
                } satisfies MessageV2.ToolPart)
              }
            }),
          ),
        )

      const attachments = result?.attachments?.map((attachment) => ({
        ...attachment,
        id: PartID.ascending(),
        sessionID,
        messageID: assistantMessage.id,
      }))

      yield* plugin.trigger(
        "tool.execute.after",
        { tool: TaskTool.id, sessionID, callID: part.id, args: taskArgs },
        result,
      )

      assistantMessage.finish = "tool-calls"
      assistantMessage.time.completed = Date.now()
      const cid = result?.metadata?.sessionId ?? childID()
      if (cid) {
        assistantMessage.cost = yield* KiloCostPropagation.childCost(sessions, SessionID.make(cid))
      }
      yield* sessions.updateMessage(assistantMessage)

      if (result && part.state.status === "running") {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: result.title,
            metadata: result.metadata,
            output: result.output,
            attachments,
            time: { ...part.state.time, end: Date.now() },
          },
        } satisfies MessageV2.ToolPart)
      }

      if (!result) {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "error",
            error: error ? `Tool execution failed: ${error.message}` : "Tool execution failed",
            time: {
              start: part.state.status === "running" ? part.state.time.start : Date.now(),
              end: Date.now(),
            },
            metadata: part.state.status === "pending" ? undefined : part.state.metadata,
            input: part.state.input,
          },
        } satisfies MessageV2.ToolPart)
      }

      if (!task.command) return

      const summaryUserMsg: MessageV2.User = {
        id: MessageID.ascending(),
        sessionID,
        role: "user",
        time: { created: Date.now() },
        agent: lastUser.agent,
        model: lastUser.model,
        editorContext: lastUser.editorContext,
      }
      yield* sessions.updateMessage(summaryUserMsg)
      yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: summaryUserMsg.id,
        sessionID,
        type: "text",
        text: "Summarize the task tool output above and continue with your task.",
        synthetic: true,
      } satisfies MessageV2.TextPart)
    })

    const shellImpl = Effect.fn("SessionPrompt.shellImpl")(function* (input: ShellInput, ready?: Latch.Latch) {
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const markReady = ready ? ready.open.pipe(Effect.asVoid) : Effect.void
          const { msg, part, cwd } = yield* Effect.gen(function* () {
            const ctx = yield* InstanceState.context
            const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
            if (session.revert) {
              yield* revert.cleanup(session)
            }
            const agent = yield* agents.get(input.agent)
            if (!agent) {
              const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
              const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
              const error = new NamedError.Unknown({ message: `Agent not found: "${input.agent}".${hint}` })
              yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
              throw error
            }
            const model = yield* NoCowboySessionPrompt.resolveAgentModel({
              agent,
              explicit: input.model,
              current: () => currentModel(input.sessionID),
              available: (candidate) =>
                provider
                  .getModel(candidate.providerID, candidate.modelID)
                  .pipe(Effect.as(true), Effect.catchCause(() => Effect.succeed(false))),
            })
            const userMsg: MessageV2.User = {
              id: input.messageID ?? MessageID.ascending(),
              sessionID: input.sessionID,
              time: { created: Date.now() },
              role: "user",
              agent: input.agent,
              model: { providerID: model.providerID, modelID: model.modelID },
            }
            yield* sessions.updateMessage(userMsg)
            const userPart: MessageV2.Part = {
              type: "text",
              id: PartID.ascending(),
              messageID: userMsg.id,
              sessionID: input.sessionID,
              text: "The following tool was executed by the user",
              synthetic: true,
            }
            yield* sessions.updatePart(userPart)

            const msg: MessageV2.Assistant = {
              id: MessageID.ascending(),
              sessionID: input.sessionID,
              parentID: userMsg.id,
              mode: input.agent,
              agent: input.agent,
              cost: 0,
              path: { cwd: ctx.directory, root: ctx.worktree },
              time: { created: Date.now() },
              role: "assistant",
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: model.modelID,
              providerID: model.providerID,
            }
            yield* sessions.updateMessage(msg)
            const callID = ulid()
            const started = Date.now()
            const part: MessageV2.ToolPart = {
              type: "tool",
              id: PartID.ascending(),
              messageID: msg.id,
              sessionID: input.sessionID,
              tool: ShellID.ToolID,
              callID,
              state: {
                status: "running",
                time: { start: started },
                input: { command: input.command },
              },
            }
            yield* sessions.updatePart(part)
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Shell.Started, {
                sessionID: input.sessionID,
                timestamp: DateTime.makeUnsafe(started),
                callID: part.callID,
                command: input.command,
              })
            }
            return { msg, part, cwd: ctx.directory }
          }).pipe(Effect.ensuring(markReady))

          const cfg = yield* config.get()
          const sh = Shell.preferred(cfg.shell)
          const args = Shell.args(sh, input.command, cwd)
          let output = ""
          let aborted = false
          let timeout: string | undefined

          const finish = Effect.uninterruptible(
            Effect.gen(function* () {
              if (aborted) {
                output += "\n\n" + ["<metadata>", "User aborted the command", "</metadata>"].join("\n")
              }
              if (timeout) output += "\n\n" + ["<metadata>", timeout, "</metadata>"].join("\n")
              const completed = Date.now()
              if (flags.experimentalEventSystem) {
                yield* events.publish(SessionEvent.Shell.Ended, {
                  sessionID: input.sessionID,
                  timestamp: DateTime.makeUnsafe(completed),
                  callID: part.callID,
                  output,
                })
              }
              if (!msg.time.completed) {
                msg.time.completed = completed
                yield* sessions.updateMessage(msg)
              }
              if (part.state.status === "running") {
                part.state = {
                  status: "completed",
                  time: { ...part.state.time, end: completed },
                  input: part.state.input,
                  title: "",
                  metadata: { output, description: "" },
                  output,
                }
                yield* sessions.updatePart(part)
              }
            }),
          )

          const exit = yield* restore(
            Effect.gen(function* () {
              const shellEnv = yield* plugin.trigger(
                "shell.env",
                { cwd, sessionID: input.sessionID, callID: part.callID },
                { env: {} },
              )
              const cmd = ChildProcess.make(sh, args, {
                cwd,
                extendEnv: true,
                env: { ...shellEnv.env, TERM: "dumb" },
                stdin: "ignore",
                forceKillAfter: "3 seconds",
              })
              const handle = yield* spawner.spawn(cmd)
              timeout = yield* CommandTimeout.drain(
                handle,
                Stream.runForEach(Stream.decodeText(handle.all), (chunk) =>
                  Effect.gen(function* () {
                    output += chunk
                    if (part.state.status === "running") {
                      part.state.metadata = { output, description: "" }
                      yield* sessions.updatePart(part)
                    }
                  }),
                ),
                "shell command terminated",
              )
            }).pipe(Effect.scoped, Effect.orDie),
          ).pipe(Effect.exit)

          if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) && !Cause.hasDies(exit.cause)) {
            aborted = true
          }
          yield* finish

          if (Exit.isFailure(exit) && !aborted && !Cause.hasInterruptsOnly(exit.cause)) {
            return yield* Effect.failCause(exit.cause)
          }

          return { info: msg, parts: [part] }
        }),
      )
    })

    const getModel = Effect.fn("SessionPrompt.getModel")(function* (
      providerID: ProviderID,
      modelID: ModelID,
      sessionID: SessionID,
    ) {
      const exit = yield* provider.getModel(providerID, modelID).pipe(Effect.exit)
      if (Exit.isSuccess(exit)) return exit.value
      const err = Cause.squash(exit.cause)
      if (Provider.ModelNotFoundError.isInstance(err)) {
        const hint = err.suggestions?.length ? ` Did you mean: ${err.suggestions.join(", ")}?` : ""
        const empty = err.modelsEmpty ? " No models are currently available." : ""
        yield* bus.publish(Session.Event.Error, {
          sessionID,
          error: new NamedError.Unknown({
            message: `Model not found: ${err.providerID}/${err.modelID}.${hint}${empty}`,
          }).toObject(),
        })
      }
      return yield* Effect.die(err)
    })

    const currentModel = Effect.fnUntraced(function* (sessionID: SessionID) {
      const current = Database.use((db) =>
        db.select({ model: SessionTable.model }).from(SessionTable).where(eq(SessionTable.id, sessionID)).get(),
      )
      if (current?.model) {
        return {
          providerID: ProviderID.make(current.model.providerID),
          modelID: ModelID.make(current.model.id),
          ...(current.model.variant && current.model.variant !== "default" ? { variant: current.model.variant } : {}),
        }
      }
      const match = yield* sessions
        .findMessage(sessionID, (m) => m.info.role === "user" && !!m.info.model)
        .pipe(Effect.orDie)
      if (Option.isSome(match) && match.value.info.role === "user") return match.value.info.model
      return yield* provider.defaultModel()
    })

    const createUserMessage = Effect.fn("SessionPrompt.createUserMessage")(function* (input: PromptInput) {
      const agentName = input.agent
      const ag = agentName ? yield* agents.get(agentName) : yield* agents.defaultInfo()
      if (!ag) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      const current = Database.use((db) =>
        db
          .select({ agent: SessionTable.agent, model: SessionTable.model })
          .from(SessionTable)
          .where(eq(SessionTable.id, input.sessionID))
          .get(),
      )
      const resolveAvailable = (candidate: { providerID: ProviderID; modelID: ModelID }) =>
        provider
          .getModel(candidate.providerID, candidate.modelID)
          .pipe(Effect.as(true), Effect.catchCause(() => Effect.succeed(false)))
      const resolved = yield* NoCowboySessionPrompt.resolveAgentModel({
        agent: ag,
        explicit: input.model,
        current: () => currentModel(input.sessionID),
        available: resolveAvailable,
      })
      // Cost governance: the session row carries cumulative usage, so the budget
      // is checked once per turn, before the model is used.
      const budgetInfo = yield* sessions.get(input.sessionID)
      const model = yield* NoCowboySessionPrompt.applyBudget({
        model: resolved,
        costUsd: budgetInfo.cost ?? 0,
        tokens:
          (budgetInfo.tokens?.input ?? 0) +
          (budgetInfo.tokens?.output ?? 0) +
          (budgetInfo.tokens?.reasoning ?? 0),
        budget: (yield* config.get()).budget,
        available: resolveAvailable,
      })
      const same = ag.model && model.providerID === ag.model.providerID && model.modelID === ag.model.modelID
      const full =
        !input.variant && ag.variant && same
          ? yield* provider
              .getModel(model.providerID, model.modelID)
              .pipe(Effect.catchIf(Provider.ModelNotFoundError.isInstance, () => Effect.succeed(undefined)))
          : undefined
      const variant = input.variant ?? (ag.variant && full?.variants?.[ag.variant] ? ag.variant : undefined)

      const info: MessageV2.User = {
        id: input.messageID ?? MessageID.ascending(),
        role: "user",
        sessionID: input.sessionID,
        time: { created: Date.now() },
        tools: input.tools,
        agent: ag.name,
        model: {
          providerID: model.providerID,
          modelID: model.modelID,
          variant,
        },
        system: input.system,
        format: input.format,
        editorContext: input.editorContext,
      }

      if (current?.agent !== info.agent) {
        yield* events.publish(SessionEvent.AgentSwitched, {
          sessionID: input.sessionID,
          timestamp: DateTime.makeUnsafe(info.time.created),
          agent: info.agent,
        })
      }
      if (
        current?.model?.providerID !== info.model.providerID ||
        current.model.id !== info.model.modelID ||
        (current.model.variant === "default" ? undefined : current.model.variant) !== info.model.variant
      ) {
        yield* events.publish(SessionEvent.ModelSwitched, {
          sessionID: input.sessionID,
          timestamp: DateTime.makeUnsafe(info.time.created),
          model: {
            id: ModelV2.ID.make(info.model.modelID),
            providerID: ProviderV2.ID.make(info.model.providerID),
            variant: ModelV2.VariantID.make(info.model.variant ?? "default"),
          },
        })
      }

      yield* Effect.addFinalizer(() => instruction.clear(info.id))

      type Draft<T> = T extends MessageV2.Part ? Omit<T, "id"> & { id?: string } : never
      const assign = (part: Draft<MessageV2.Part>): MessageV2.Part => ({
        ...part,
        id: part.id ? PartID.make(part.id) : PartID.ascending(),
      })

      const referenceContextFromFilePart = Effect.fnUntraced(function* (
        part: Extract<PromptInput["parts"][number], { type: "file" }>,
        filepath: string,
      ) {
        const name = part.filename?.replace(/#\d+(?:-\d*)?$/, "")
        if (!name) return
        const slash = name.indexOf("/")
        if (slash === -1) return

        const reference = yield* references.get(name.slice(0, slash))
        if (!reference || reference.kind === "invalid") return
        if (!AppFileSystem.contains(reference.path, filepath)) return

        const target = path.relative(reference.path, filepath).split(path.sep).join("/")
        if (!target || target.startsWith("../") || target === "..") return

        return referenceTextPart({
          reference,
          source: part.source?.text ?? { value: `@${name}`, start: 0, end: name.length + 1 },
          target,
          targetPath: filepath,
        })
      })

      const resolvePart: (part: PromptInput["parts"][number]) => Effect.Effect<Draft<MessageV2.Part>[]> = Effect.fn(
        "SessionPrompt.resolveUserPart",
      )(function* (part) {
        if (part.type === "file") {
          if (part.source?.type === "resource") {
            const { clientName, uri } = part.source
            log.info("mcp resource", { clientName, uri, mime: part.mime })
            const pieces: Draft<MessageV2.Part>[] = [
              {
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Reading MCP resource: ${part.filename} (${uri})`,
              },
            ]
            const exit = yield* mcp.readResource(clientName, uri).pipe(Effect.exit)
            if (Exit.isSuccess(exit)) {
              const content = exit.value
              if (!content) throw new Error(`Resource not found: ${clientName}/${uri}`)
              const items = Array.isArray(content.contents) ? content.contents : [content.contents]
              for (const c of items) {
                if ("text" in c && c.text) {
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: c.text,
                  })
                } else if ("blob" in c && c.blob) {
                  const mime = "mimeType" in c ? c.mimeType : part.mime
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `[Binary content: ${mime}]`,
                  })
                }
              }
              pieces.push({ ...part, messageID: info.id, sessionID: input.sessionID })
            } else {
              const error = Cause.squash(exit.cause)
              log.error("failed to read MCP resource", { error, clientName, uri })
              const message = error instanceof Error ? error.message : String(error)
              pieces.push({
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Failed to read MCP resource ${part.filename}: ${message}`,
              })
            }
            return pieces
          }
          const url = new URL(part.url)
          switch (url.protocol) {
            case "data:":
              if (part.mime === "text/plain") {
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify({ filePath: part.filename })}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: decodeDataUrl(part.url),
                  },
                  { ...part, messageID: info.id, sessionID: input.sessionID },
                ]
              }
              if (part.mime.startsWith("image/")) {
                const file: MessageV2.FilePart = {
                  ...part,
                  id: part.id ? PartID.make(part.id) : PartID.ascending(),
                  messageID: info.id,
                  sessionID: input.sessionID,
                }
                return [yield* image.normalize(file).pipe(Effect.orDie)]
              }
              break
            case "file:": {
              log.info("file", { mime: part.mime })
              const filepath = fileURLToPath(part.url)
              const referenceContext = yield* referenceContextFromFilePart(part, filepath)
              const mime = (yield* fsys.isDir(filepath)) ? "application/x-directory" : part.mime

              const { read } = yield* registry.named()
              const execRead = (args: Parameters<typeof read.execute>[0], extra?: Tool.Context["extra"]) => {
                const controller = new AbortController()
                return read
                  .execute(args, {
                    sessionID: input.sessionID,
                    abort: controller.signal,
                    agent: input.agent!,
                    messageID: info.id,
                    extra: { bypassCwdCheck: true, ...extra },
                    messages: [],
                    metadata: () => Effect.void,
                    ask: () => Effect.void,
                  })
                  .pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())))
              }

              if (mime === "text/plain") {
                let offset: number | undefined
                let limit: number | undefined
                const range = { start: url.searchParams.get("start"), end: url.searchParams.get("end") }
                if (range.start != null) {
                  const filePathURI = part.url.split("?")[0]
                  let start = parseInt(range.start)
                  let end = range.end ? parseInt(range.end) : undefined
                  if (start === end) {
                    const symbols = yield* lsp.documentSymbol(filePathURI).pipe(Effect.catch(() => Effect.succeed([])))
                    for (const symbol of symbols) {
                      let r: LSP.Range | undefined
                      if ("range" in symbol) r = symbol.range
                      else if ("location" in symbol) r = symbol.location.range
                      if (r?.start?.line && r?.start?.line === start) {
                        start = r.start.line
                        end = r?.end?.line ?? start
                        break
                      }
                    }
                  }
                  offset = Math.max(start, 1)
                  if (end) limit = end - (offset - 1)
                }
                const args = { filePath: filepath, offset, limit }
                const pieces: Draft<MessageV2.Part>[] = [
                  ...(referenceContext
                    ? [{ ...referenceContext, messageID: info.id, sessionID: input.sessionID }]
                    : []),
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                ]
                const exit = yield* provider.getModel(info.model.providerID, info.model.modelID).pipe(
                  Effect.flatMap((mdl) => execRead(args, { model: mdl })),
                  Effect.exit,
                )
                if (Exit.isSuccess(exit)) {
                  const result = exit.value
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: result.output,
                  })
                  if (result.attachments?.length) {
                    pieces.push(
                      ...result.attachments.map((a) => ({
                        ...a,
                        synthetic: true,
                        filename: a.filename ?? part.filename,
                        messageID: info.id,
                        sessionID: input.sessionID,
                      })),
                    )
                  } else {
                    pieces.push({ ...part, mime, messageID: info.id, sessionID: input.sessionID })
                  }
                } else {
                  const error = Cause.squash(exit.cause)
                  log.error("failed to read file", { error })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* bus.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                  })
                }
                return pieces
              }

              if (mime === "application/x-directory") {
                const args = { filePath: filepath }
                const exit = yield* execRead(args, { includeDirectoryFiles: true }).pipe(Effect.exit)
                if (Exit.isFailure(exit)) {
                  const error = Cause.squash(exit.cause)
                  log.error("failed to read directory", { error })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* bus.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  return [
                    ...(referenceContext
                      ? [{ ...referenceContext, messageID: info.id, sessionID: input.sessionID }]
                      : []),
                    {
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                    },
                  ]
                }
                return [
                  ...(referenceContext
                    ? [{ ...referenceContext, messageID: info.id, sessionID: input.sessionID }]
                    : []),
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: exit.value.output,
                  },
                  { ...part, mime, messageID: info.id, sessionID: input.sessionID },
                ]
              }

              if (mime.startsWith("image/")) {
                const limit = (yield* config.get()).attachment?.image?.max_base64_bytes ?? Image.MAX_BASE64_BYTES
                const stat = yield* fsys.stat(filepath).pipe(Effect.catch(Effect.die))
                const encoded = ((stat.size + 2n) / 3n) * 4n
                if (encoded > BigInt(limit))
                  return yield* Effect.die(
                    new Image.SizeError({
                      bytes: Number(encoded > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : encoded),
                      max: limit,
                      width: 0,
                      height: 0,
                      max_width: 0,
                      max_height: 0,
                    }),
                  )
              }
              const file: MessageV2.FilePart = {
                id: part.id ? PartID.make(part.id) : PartID.ascending(),
                messageID: info.id,
                sessionID: input.sessionID,
                type: "file",
                url:
                  `data:${mime};base64,` +
                  Buffer.from(yield* fsys.readFile(filepath).pipe(Effect.catch(Effect.die))).toString("base64"),
                mime,
                filename: part.filename!,
                source: part.source,
              }
              const attachment = mime.startsWith("image/") ? yield* image.normalize(file).pipe(Effect.orDie) : file
              return [
                ...(referenceContext ? [{ ...referenceContext, messageID: info.id, sessionID: input.sessionID }] : []),
                {
                  messageID: info.id,
                  sessionID: input.sessionID,
                  type: "text",
                  synthetic: true,
                  text: `Called the Read tool with the following input: {"filePath":"${filepath}"}`,
                },
                attachment,
              ]
            }
          }
        }

        if (part.type === "agent") {
          const perm = Permission.evaluate("task", part.name, ag.permission)
          const hint = perm.action === "deny" ? " . Invoked by user; guaranteed to exist." : ""
          return [
            { ...part, messageID: info.id, sessionID: input.sessionID },
            {
              messageID: info.id,
              sessionID: input.sessionID,
              type: "text",
              synthetic: true,
              text:
                " Use the above message and context to generate a prompt and call the task tool with subagent: " +
                part.name +
                hint,
            },
          ]
        }

        return [{ ...part, messageID: info.id, sessionID: input.sessionID }]
      })

      const resolvedParts = yield* Effect.forEach(input.parts, resolvePart, { concurrency: "unbounded" }).pipe(
        Effect.map((x) => x.flat().map(assign)),
      )

      yield* plugin.trigger(
        "chat.message",
        {
          sessionID: input.sessionID,
          agent: input.agent,
          model: input.model,
          messageID: input.messageID,
          variant: input.variant,
        },
        { message: info, parts: resolvedParts },
      )

      const parts = resolvedParts

      const parsed = decodeMessageInfo(info, { errors: "all", propertyOrder: "original" })
      if (Exit.isFailure(parsed)) {
        log.error("invalid user message before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          agent: info.agent,
          model: info.model,
          cause: Cause.pretty(parsed.cause),
        })
      }
      parts.forEach((part, index) => {
        const p = decodeMessagePart(part, { errors: "all", propertyOrder: "original" })
        if (Exit.isSuccess(p)) return
        log.error("invalid user part before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          partID: part.id,
          partType: part.type,
          index,
          cause: Cause.pretty(p.cause),
          part,
        })
      })

      yield* sessions.updateMessage(info)
      for (const part of parts) yield* sessions.updatePart(part)
      const nextPrompt = parts.reduce(
        (result, part) => {
          if (part.type === "text") {
            if (part.synthetic) result.synthetic.push(part.text)
            else result.text.push(part.text)
            const reference = referencePromptMetadata(part.metadata?.reference)
            if (reference) {
              result.references.push(
                new ReferenceAttachment({
                  name: reference.name,
                  kind: reference.kind,
                  uri: reference.path ? pathToFileURL(reference.path).href : undefined,
                  repository: reference.repository,
                  branch: reference.branch,
                  target: reference.target,
                  targetUri: reference.targetPath ? pathToFileURL(reference.targetPath).href : undefined,
                  problem: reference.problem,
                  source: new Source({
                    start: reference.source.start,
                    end: reference.source.end,
                    text: reference.source.value,
                  }),
                }),
              )
            }
          }
          if (part.type === "file") {
            result.files.push(
              new FileAttachment({
                uri: part.url,
                mime: part.mime,
                name: part.filename,
                source: part.source
                  ? new Source({
                      start: part.source.text.start,
                      end: part.source.text.end,
                      text: part.source.text.value,
                    })
                  : undefined,
              }),
            )
          }
          if (part.type === "agent") {
            result.agents.push(
              new AgentAttachment({
                name: part.name,
                source: part.source
                  ? new Source({
                      start: part.source.start,
                      end: part.source.end,
                      text: part.source.value,
                    })
                  : undefined,
              }),
            )
          }
          return result
        },
        {
          text: [] as string[],
          files: [] as FileAttachment[],
          agents: [] as AgentAttachment[],
          references: [] as ReferenceAttachment[],
          synthetic: [] as string[],
        },
      )
      // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
      if (flags.experimentalEventSystem) {
        yield* events.publish(SessionEvent.Prompted, {
          sessionID: input.sessionID,
          timestamp: DateTime.makeUnsafe(info.time.created),
          prompt: {
            text: nextPrompt.text.join("\n"),
            files: nextPrompt.files,
            agents: nextPrompt.agents,
            references: nextPrompt.references,
          },
        })
      }
      for (const text of nextPrompt.synthetic) {
        // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
        if (flags.experimentalEventSystem) {
          yield* events.publish(SessionEvent.Synthetic, {
            sessionID: input.sessionID,
            timestamp: DateTime.makeUnsafe(info.time.created),
            text,
          })
        }
      }

      return { info, parts }
    }, Effect.scoped)

    const prompt: (input: PromptInput) => Effect.Effect<MessageV2.WithParts> = Effect.fn("SessionPrompt.prompt")(
      function* (input: PromptInput) {
        const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
        yield* revert.cleanup(session)
        yield* NoCowboySessionPrompt.recoverDanglingAssistant({ sessionID: input.sessionID, status, sessions })
        yield* NoCowboySessionPrompt.recoverProviderFinishError({ sessionID: input.sessionID, status, sessions })
        const message = yield* createUserMessage(input)
        yield* sessions.touch(input.sessionID)

        const permissions: Permission.Ruleset = []
        for (const [t, enabled] of Object.entries(input.tools ?? {})) {
          permissions.push({ permission: t, action: enabled ? "allow" : "deny", pattern: "*" })
        }
        if (permissions.length > 0) {
          const merged = NoCowboySessionPrompt.mergeToolPermissions({
            existing: session.permission ?? [],
            toggles: permissions,
          })
          session.permission = merged
          yield* sessions.setPermission({ sessionID: session.id, permission: merged })
        }

        // handle.process can return. Adding a new user message is the signal that any
        // pending tool prompt is superseded, so we dismiss even on the noReply path.
        // Critically we never cancel the in-flight fiber here — that would abort the
        // streamText call mid-tokens and cut off the assistant reply. The enqueue call
        // below serializes this prompt after the current turn's current LLM step, and
        // runLoop checks hasFollowup between steps to break out once it has been
        // enqueued during the turn.
        yield* Effect.promise(() => Suggestion.dismissAll(input.sessionID))
        yield* question.dismissAll(input.sessionID)
        if (input.noReply === true) return message
        // Queue tails and runner fibers can resume outside the HTTP request's
        // ambient instance context; bridge both Effect refs and legacy ALS.
        const bridge = yield* runner()
        // The queue generation is snapshotted BEFORE the turn runs: a user
        // abort (ESC) bumps it at any point — during the auto turn, between two
        // hops, or inside a hop — and the chain must see that as an explicit
        // cancellation instead of a preemption to retry.
        const generation = NoCowboySessionPromptQueue.generation(input.sessionID)
        // nocowboy_change: the internal handoff is a structured Handoff; the
        // textual `#route:` directive is supported through a compatibility
        // adapter. A routed turn may itself hand off, so the cascade
        // (architect → planner → worker → reviewer → auto) is a CHAIN of
        // directives executed in this same session — never subagents.
        //
        // The chain runs INSIDE the queue slot that started this turn: a routed
        // turn is the same turn continuing under another agent, not a second
        // queued prompt. That placement is the fix for the routed task that
        // never reached the target: when the chain was enqueued from outside the
        // slot, a user prompt typed while the hop ran was newer than the hop's
        // slot, `hasFollowup` broke the hop between steps and the queued prompt
        // took the turn — the routed work was cut off (or never started). Inside
        // the slot the chain owns the turn, the queued prompt waits behind it
        // and runs right after, in the order the user sees in the UI.
        const handoffs = Effect.fn("SessionPrompt.handoffs")(function* (first: MessageV2.WithParts) {
          let result = first
          // nocowboy_change: every way the handoff loop can stop — a dropped
          // target, an echo, a routed turn that produced no work, a user abort
          // and the hop budget — is tracked so the user is told the chain
          // stopped instead of watching the turn just end.
          let routedHops = 0
          let handoffStopped = false
          // nocowboy_change: the chain guard is keyed by message IDENTITY, not
          // by text. `consumedMessageID` is the message already used as a
          // handoff source — it can never be used again — and `handedText` is
          // what the current target was handed, so a verbatim echo ends the
          // chain instead of being re-parsed into a self-route. This is what
          // makes an auto → worker → auto echo loop impossible.
          let consumedMessageID: string | undefined
          let handedText: string | undefined
          // The role the chain last handed the turn to. `result` is the turn
          // that STARTED the chain, so it names `auto` forever; the agent that
          // just ended on prose is the one this chain routed to.
          let routedAgent: string | undefined
          // One bounded nudge per prompt turn: a forgotten directive gets exactly
          // one explicit retry, a second one is a real failure.
          let hubNudged = false
          /** Ordered `from->to` pairs of this chain: the loop guard's evidence. */
          const pairHistory: string[] = []
          // nocowboy_change: one user-visible toast per stopped chain. The
          // handoff loop used to end silently in every case but `hop-limit`.
          const stopChain = (reason: HandoffStopReason, target: string) =>
            bus
              .publish(TuiEvent.ToastShow, {
                // The descriptor owns the colour: green for a completed run,
                // red for a broken handoff, yellow for an interruption.
                ...describeDroppedHandoff({
                  reason,
                  currentAgent: result.info.role === "assistant" ? result.info.agent : undefined,
                  target,
                }),
                duration: 8000,
              })
              .pipe(Effect.ignore)
          // A child (subagent) session never routes the user's session.
          if (session.parentID) return result
          // The turn's anchor: every assistant step created for the prompt that
          // started this chain shares its `parentID`, so `anchor` is what
          // separates the CURRENT turn from older directives in the history.
          const anchor = result.info.role === "assistant" ? result.info.parentID : result.info.id
          // A user abort bumps the queue generation (snapshotted before this
          // turn began); a hop that produced nothing after a bump was cancelled
          // on purpose and must not be silently re-run, while an unchanged
          // generation means the hop was preempted (something else interrupted
          // the run) and is put back.
          const chain = Effect.fnUntraced(function* () {
            for (let hop = 0; hop < MAX_ROUTE_HOPS; hop++) {
              const hopNumber = hop + 1
              // A synthetic nudge goes back to the hub itself. It must not pass
              // through the self-route classifier: the hub is the router, so
              // "auto -> auto" is exactly the intent here.
              let nudgeHop = false
              // A directive may sit in an earlier assistant step than the last
              // one (the final step is often the text after a tool result), so
              // read the whole turn — not just the message the loop returned.
              const turnMessages = yield* MessageV2.filterCompactedEffect(input.sessionID)
              const source = handoffSourceOf(turnMessages, anchor) ?? result
              const routeText = assistantText(source)
              const sourceMessageID = source.info.id
              const guard = guardHandoff({
                messageID: sourceMessageID,
                text: routeText,
                consumedMessageID,
                handedText,
              })
              if (guard === "echo") {
                // The routed agent repeated its assignment instead of doing it.
                // End the chain gracefully — never classify the echo as a
                // self-route and never spin on it.
                const echoed = parseHandoffAny(handedText ?? routeText)
                handoffLog.info("handoff chain ended", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  target: echoed?.target ?? "",
                  verdict: "none",
                  stop: "echo",
                })
                yield* stopChain("echo", echoed?.target ?? "")
                handoffStopped = true
                break
              }
              // The agent that wrote the directive, under its canonical name
              // (the message records `build` as `worker`, so comparing raw
              // tokens would miss a self-route and spin the chain).
              const current = source.info.role === "assistant" ? source.info.agent : undefined
              let handoff = guard === "consumed" ? null : parseHandoffAny(routeText)
              // `#route: none` is the hub closing the chain on purpose. Without
              // it the only way to finish is prose, which is indistinguishable
              // from a forgotten directive.
              if (handoff && isTerminalRoute(handoff.target)) {
                handoffLog.info("handoff chain completed", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  verdict: "none",
                  stop: "completed",
                })
                // A chain that actually hopped ends green; a plain auto answer
                // (hop 0) is not a chain and must not spam "Run complete".
                if (hop > 0) yield* stopChain("completed", "")
                break
              }
              // Only `auto` routes. A finished role always returns the turn to
              // the hub, and a directive it wrote is a PROPOSAL the hub may take
              // or ignore. Chaining roles to each other (worker → reviewer →
              // worker) puts nobody in charge and loops; ending on prose left the
              // pipeline waiting for a human "continue" (2026-11-12).
              //
              // A FAILED turn is not a role that forgot its directive: the
              // provider died, and re-driving the hub spends a second failing
              // request. The error stays on the role's message and the chain
              // reports the stop it already reported for a dead turn.
              const failed = [source, result].some(
                (msg) =>
                  msg.info.role === "assistant" &&
                  (msg.info.error !== undefined || (msg.info as { finish?: string }).finish === "error"),
              )
              // nocowboy_change: the last hop's target is the authority on who
              // just finished. The anchor scan resolves to an older role's message
              // when that is the one carrying a directive, and reading its agent
              // made the hub look like a role that owed a `#route` — the chain
              // stopped silently right after reviewer→auto instead of nudging the
              // hub (2026-11-13, hop=4 stop=no-directive).
              const role = finishedRole({
                routedAgent,
                messageAgent: source.info.role === "assistant" ? source.info.agent : undefined,
                current,
              })
              // A directive already consumed as a handoff source is an OLDER
              // message, not this turn's attempt: the anchor scan finds it again
              // on every step. Counting it made a role's own prose look like a
              // written-but-unparsable directive (2026-11-13).
              const wroteRoute = guard === "consumed" ? false : hasRouteAttempt(routeText)
              // A role may close the chain deliberately from anywhere.
              if (!failed && handoff && isTerminalRoute(handoff.target)) {
                handoffLog.info("handoff chain closed by the role", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  verdict: "none",
                  stop: "completed",
                })
                if (hop > 0) yield* stopChain("completed", "")
                break
              }
              // Stage routing (ADR-022): a pipeline role hands to the next stage
              // directly. The hub is no longer in the middle of the pipeline, so
              // a directive is a validated override and a role that ends without
              // one advances to its stage default — forgetting `#route` cannot
              // stop the chain. The matrix plus the pair guard own the loop that
              // the hub used to own.
              if (!failed && role && role !== "auto") {
                if (handoff && classifyPipelineTransition({ from: role, to: handoff.target }) === "illegal") {
                  handoffLog.info("handoff illegal transition ignored", {
                    sessionID: input.sessionID,
                    hop: hopNumber,
                    sourceMessageID,
                    target: handoff.target,
                    verdict: "drop:illegal",
                  })
                  yield* bus
                    .publish(TuiEvent.ToastShow, {
                      title: "Handoff ignored",
                      message: `"${role}" proposed ${handoff.target} — not a legal next stage. Advancing to the default.`,
                      variant: "warning",
                      duration: 6000,
                    })
                    .pipe(Effect.ignore)
                  handoff = null
                }
                if (!handoff && hop > 0 && !wroteRoute) {
                  const next = pipelineDefault(role)
                  if (next) {
                    handoff = {
                      target: next,
                      reason: "pipeline default",
                      context: "Continue the pipeline from the previous turn.",
                      artifacts: [],
                    }
                    handoffLog.info("handoff defaulted to the next stage", {
                      sessionID: input.sessionID,
                      hop: hopNumber,
                      sourceMessageID,
                      target: next,
                      verdict: "accept",
                    })
                  }
                }
                // A non-pipeline role (a companion answer) ending in prose is a
                // normal end, not a broken handoff.
                if (!handoff && !wroteRoute) {
                  handoffLog.info("handoff chain completed", {
                    sessionID: input.sessionID,
                    hop: hopNumber,
                    sourceMessageID,
                    verdict: "none",
                    stop: "completed",
                  })
                  if (hop > 0) yield* stopChain("completed", "")
                  break
                }
              }
              // The hub is the only router, so its turn ending with prose is
              // how a completed chain finishes — but it is also what a
              // forgotten directive looks like. `hasRouteAttempt` keeps a
              // written-but-unparsable route (`#route:` with no target) loud.
              // The decision carries its inputs in the log: a silent stop used
              // to leave no way to tell "the hub finished" from "the hub was
              // not recognised" (2026-11-13).
              const wroteRouteLine = hasRouteAttempt(routeText)
              const spoke = assistantText(source).trim().length > 0
              const hubEnded = hubEndedChain({ role, wroteRoute: wroteRouteLine })
              const hubAction = hubActionAfterHop({
                hop,
                nudged: hubNudged,
                wroteRoute: wroteRouteLine,
                spoke,
                hubEnded,
              })
              if (!handoff) {
                if (hubAction === "skip") {
                  handoffLog.info("handoff chain completed", {
                    sessionID: input.sessionID,
                    hop: hopNumber,
                    sourceMessageID,
                    verdict: "none",
                    stop: "completed",
                    role,
                    hubEnded,
                    action: hubAction,
                  })
                  // The hub ended a chain that hopped: that IS the finish
                  // line, so show it as one (green "Run complete"), never as a
                  // stopped handoff. A hop-0 answer is ordinary chat, not a
                  // finished chain, and stays silent.
                  if (hop > 0) yield* stopChain("completed", "")
                  break
                }
                if (hubAction === "nudge") {
                  hubNudged = true
                  nudgeHop = true
                  handoffLog.info("handoff chain nudged", {
                    sessionID: input.sessionID,
                    hop: hopNumber,
                    sourceMessageID,
                    verdict: "none",
                    stop: "nudged",
                    role,
                    hubEnded,
                    action: hubAction,
                  })
                  handoff = {
                    target: "auto",
                    reason: "the hub ended the chain without a #route",
                    context:
                      "You ended the chain without a #route directive. Route the next role with `#route: <role>`, " +
                      "or close the chain deliberately with `#route: none`. Nothing moves until you do.",
                    artifacts: [],
                  }
                }
              }
              if (!handoff) {
                // No role to hand back from (a role that is not the hub, or an
                // unreadable turn): the chain really ends here, and it says so.
                const stop: "consumed" | "no-directive" =
                  hop > 0 || guard !== "consumed" ? "no-directive" : "consumed"
                handoffLog.info("handoff chain ended", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  verdict: "none",
                  stop,
                  role,
                  hubEnded,
                  action: hubAction,
                })
                if (hop > 0) {
                  yield* stopChain("no-directive", current ?? "")
                  handoffStopped = true
                }
                break
              }
              const exit = yield* Effect.exit(agents.get(handoff.target))
              const nextAgent: Agent.Info | undefined = exit._tag === "Success" ? exit.value : undefined
              // Only user-facing agents take over the session: subagents,
              // hidden internal agents (title/summary/compaction) and the agent
              // that just finished are never a valid `#route:` target. The
              // classifier owns those rules; the loop only acts on its verdict.
              // `current` is the agent of the message that CARRIED the directive,
              // which may be an older turn (the worker wrote prose, so the scan
              // found auto's original directive). The role that just finished is
              // `role`; classifying against `current` misread a legitimate hop
              // back to auto as a self-route and dropped it.
              const verdict = nudgeHop
                ? { action: "hop" as const, agent: handoff.target }
                : classifyHandoffTarget({
                    target: handoff.target,
                    currentAgent: role,
                    resolved: nextAgent,
                  })
              if (verdict.action === "drop") {
                handoffLog.info("handoff dropped", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  target: handoff.target,
                  verdict: `drop:${verdict.reason}`,
                  stop: verdict.reason,
                })
                // nocowboy_change: a dropped handoff must never be silent.
                yield* bus
                  .publish(TuiEvent.ToastShow, {
                    ...describeDroppedHandoff({
                      reason: verdict.reason,
                      currentAgent: role,
                      target: handoff.target,
                    }),
                    duration: 8000,
                  })
                  .pipe(Effect.ignore)
                handoffStopped = true
                break
              }
              // A user abort (ESC) that arrived after this chain started — during the
              // auto turn or between two hops — stops the chain here. The routed
              // task is never executed behind the user's back, and the stop is
              // visible: an INFO verdict plus a toast, never a silent turn end.
              if (NoCowboySessionPromptQueue.cancelledSince(input.sessionID, generation)) {
                handoffLog.info("handoff chain ended", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  target: verdict.agent,
                  verdict: "stop",
                  stop: "cancelled",
                })
                yield* stopChain("cancelled", verdict.agent)
                handoffStopped = true
                break
              }
              handoffLog.info("handoff accepted", {
                sessionID: input.sessionID,
                hop: hopNumber,
                sourceMessageID,
                target: verdict.agent,
                verdict: "accept",
              })
              // nocowboy_change: a routed turn has no user message of its own,
              // so the handoff context must be carried explicitly. Without it
              // the target agent only sees the previous agent's text as the
              // last assistant message and can echo it instead of doing the
              // task. A structured handoff may carry no reason, context or
              // artifacts; the routed turn still needs an imperative to answer,
              // never an empty message it can mirror.
              const routedTask =
                [
                  handoff.reason ? `Reason: ${handoff.reason}` : "",
                  handoff.context,
                  handoff.artifacts.length > 0
                    ? `Artifacts:\n${handoff.artifacts.map((a) => `- ${a}`).join("\n")}`
                    : "",
                ]
                  .filter((x) => x.trim().length > 0)
                  .join("\n\n") || `Handoff to ${verdict.agent}: continue the task in the conversation above.`
              // The message that is about to drive this hop is consumed exactly
              // once, and its text is remembered for echo detection.
              consumedMessageID = sourceMessageID
              handedText = routeText
              routedAgent = verdict.agent
              const runHop = () =>
                loop({
                  sessionID: input.sessionID,
                  agentOverride: verdict.agent,
                  ...(routedTask ? { routedTask } : {}),
                  snapshotInitialization: undefined,
                })
              // nocowboy_change: a hop counts only when the routed turn actually
              // ran as the target — a NEW assistant message with parts under it.
              // Otherwise the switch was cosmetic (or the hop never started) and
              // the chain must say so instead of silently ending as if the work
              // happened.
              //
              // A hop interrupted mid-stream also leaves an assistant message
              // behind (housekeeping parts such as step-start, an aborted error,
              // no finish reason). That is not work: without the finish check an
              // aborted hop looked like a completed one and its cancellation was
              // silent — exactly the invisible stop this fix exists to remove.
              const producedBy = (message: MessageV2.WithParts) =>
                routedTurnRan({
                  sourceMessageID,
                  targetAgent: verdict.agent,
                  messageID: message.info.id,
                  role: message.info.role,
                  agent: message.info.role === "assistant" ? message.info.agent : undefined,
                  parts: message.parts.length,
                }) &&
                message.info.role === "assistant" &&
                message.info.finish !== undefined &&
                message.info.error === undefined
              let retried = false
              let next = yield* runHop()
              let settlement = settleHop({
                produced: producedBy(next),
                cancelled: NoCowboySessionPromptQueue.cancelledSince(input.sessionID, generation),
                retried,
              })
              if (settlement.action === "retry") {
                // The hop produced nothing while the queue was NOT cancelled:
                // something interrupted the run before the target could work.
                // Nothing was written, so putting the hop back is safe — and it
                // is the only way a preempted routed task is not lost.
                retried = true
                handoffLog.info("handoff preempted, re-queuing", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  target: verdict.agent,
                  verdict: "retry",
                  stop: "preempted",
                })
                yield* stopChain("preempted", verdict.agent)
                next = yield* runHop()
                settlement = settleHop({
                  produced: producedBy(next),
                  cancelled: NoCowboySessionPromptQueue.cancelledSince(input.sessionID, generation),
                  retried,
                })
              }
              result = next
              if (settlement.action === "stop") {
                handoffLog.info("handoff chain ended", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  target: verdict.agent,
                  verdict: "stop",
                  stop: settlement.reason,
                })
                yield* stopChain(settlement.reason, verdict.agent)
                handoffStopped = true
                break
              }
              handoffLog.info("handoff ran", {
                sessionID: input.sessionID,
                hop: hopNumber,
                sourceMessageID,
                target: verdict.agent,
                messageID: next.info.id,
                verdict: "ran",
              })
              // nocowboy_change: a routed turn that made no tool call did no
              // work — the production echo was exactly this (166 output tokens,
              // zero tools). Say it in the log instead of letting the chain look
              // like a completed handoff; the user-facing toast is `echo`/`no-work`
              // above when the turn is an echo.
              if (!next.parts.some((part) => part.type === "tool")) {
                log.error("routed turn produced no work", {
                  sessionID: input.sessionID,
                  target: verdict.agent,
                  sourceMessageID,
                  messageID: next.info.id,
                  chars: assistantText(next).length,
                })
              }
              routedHops++
              pairHistory.push(`${role ?? "?"}->${verdict.agent}`)
              if (routeLoop(pairHistory)) {
                handoffLog.info("handoff chain ended", {
                  sessionID: input.sessionID,
                  hop: hopNumber,
                  sourceMessageID,
                  target: verdict.agent,
                  verdict: "stop",
                  stop: "loop",
                })
                yield* stopChain("loop", verdict.agent)
                handoffStopped = true
                break
              }
            }
            // nocowboy_change: the hop budget cut the chain — the last routed
            // turn still asked to hand off, its directive was not consumed yet,
            // and there is no iteration left to run it. Say so instead of ending
            // silently.
            if (!handoffStopped && routedHops === MAX_ROUTE_HOPS) {
              const turnMessages = yield* MessageV2.filterCompactedEffect(input.sessionID)
              const source = handoffSourceOf(turnMessages, anchor)
              const routeText = source ? assistantText(source) : ""
              const guard = source
                ? guardHandoff({
                    messageID: source.info.id,
                    text: routeText,
                    consumedMessageID,
                    handedText,
                  })
                : "consumed"
              const handoff = guard === "new" ? parseHandoffAny(routeText) : null
              if (handoff && source) {
                const current = source.info.role === "assistant" ? source.info.agent : undefined
                handoffLog.info("handoff chain ended", {
                  sessionID: input.sessionID,
                  hop: MAX_ROUTE_HOPS,
                  sourceMessageID: source.info.id,
                  target: handoff.target,
                  verdict: "stop",
                  stop: "hop-limit",
                })
                yield* bus
                  .publish(TuiEvent.ToastShow, {
                    ...describeDroppedHandoff({
                      reason: "hop-limit",
                      currentAgent: current,
                      target: handoff.target,
                    }),
                    duration: 8000,
                  })
                  .pipe(Effect.ignore)
              }
            }
          })
          // While the chain is active the session turn belongs to the routed
          // agent: a prompt queued mid-hop waits for it (runLoop checks
          // `handoffActive`) instead of breaking the hop between steps.
          yield* NoCowboySessionPromptQueue.handoffScope(input.sessionID, chain())
          return result
        })
        return yield* NoCowboySessionPromptQueue.enqueue(
          input.sessionID,
          message.info.id,
          bridge.run(
            Effect.gen(function* () {
              const first = yield* loop({
                sessionID: input.sessionID,
                snapshotInitialization: input.snapshotInitialization,
              })
              return yield* handoffs(first)
            }).pipe(Effect.orDie),
          ),
          bridge.run(lastAssistant(input.sessionID)),
        )
      },
      Effect.catchTag("NotFoundError", Effect.die),
    )

    const lastAssistant = Effect.fnUntraced(function* (sessionID: SessionID) {
      for (let attempt = 0; attempt < 10; attempt++) {
        const match = yield* sessions.findMessage(sessionID, (m) => m.info.role !== "user")
        if (Option.isSome(match)) return match.value
        const msgs = yield* sessions.messages({ sessionID, limit: 1 })
        if (msgs.length > 0) return msgs[0]
        yield* Effect.sleep("50 millis")
      }
      throw new Error("Impossible")
    })

    const closeReasons = new Map<string, NoCowboySession.CloseReason>()
    // One idle watcher per session. The watcher is armed at the end of every
    // turn; a session that is already being watched does not get a second one.
    const idleWatching = new Set<SessionID>()

    /**
     * Arm idle compaction for `sessionID`.
     *
     * The watcher waits until the shared activity heartbeat says the session
     * has been idle for the configured window, then asks the compaction
     * service for one tick. A skipped tick ends the watcher: the next user turn
     * re-arms it, so an idle session cannot poll forever. A `not-idle` result
     * (a touch raced the timer) loops back to waiting.
     */
    const PRESSURE_IDLE_MS = 30_000
    const watchIdle = Effect.fnUntraced(function* (sessionID: SessionID) {
      if (idleWatching.has(sessionID)) return
      const settings = IdleCompaction.settings({ cfg: yield* config.get() })
      if (!settings.enabled || settings.idleMs <= 0) return
      idleWatching.add(sessionID)
      // Under memory pressure a five-minute idle window keeps the context alive
      // far longer than the process can afford; compact at the first quiet
      // moment instead. The pressure flag is cleared by the guard once anon
      // bytes fall below the relief threshold.
      const window = () => (MemoryGuard.underPressure() ? Math.min(settings.idleMs, PRESSURE_IDLE_MS) : settings.idleMs)
      yield* Effect.gen(function* () {
        while (true) {
          // The wait and the decision must agree on the window. Passing the
          // narrowed window makes `not-idle` a race (a touch landed between the
          // wait and the read), never the normal path: with only the wait
          // narrowed, the watcher woke at 30 s, the decision still required
          // 300 s, and the loop re-asked without sleeping — a busy loop that
          // logged thousands of ticks per hour (measured 2026-11-11).
          const idleMs = window()
          yield* activity.waitUntilIdle(sessionID, idleMs)
          const result = yield* compaction.idle({ sessionID, idleMs })
          yield* elog.info("idle compaction tick", { sessionID, result, idleMs })
          if (result.compacted) return
          if (result.reason === "not-idle") {
            // A touched session is not the same as "ask again right now".
            yield* Effect.sleep("1 second")
            continue
          }
          return
        }
      }).pipe(
        Effect.ensuring(Effect.sync(() => idleWatching.delete(sessionID))),
        Effect.forkIn(scope),
      )
    })

    const runLoop: (input: LoopInput) => Effect.Effect<MessageV2.WithParts, NotFoundError> = Effect.fn(
      "SessionPrompt.run",
    )(function* (input: LoopInput) {
      const sessionID = input.sessionID
      const envCache: NoCowboySessionPrompt.EnvCache = {}
      closeReasons.delete(sessionID)
      let compactionAttempts = 0
      let stopHookContinues = 0
      let autoContinues = 0 // nocowboy_change - autopilot per-turn continuation budget
      // nocowboy_change - liveness of a judged goal: the repository fingerprint
      // and the last assistant finals. A goal that keeps "verifying" the same
      // state is stopped instead of re-injected forever (2026-11-10 loop).
      let progress: ProgressSnapshot | undefined
      let progressCount = 0
      const recentFinals: string[] = []
      // nocowboy_change - track consecutive continuations on an unchanged stage
      const autoStages = new Map<string, { key: string; count: number }>()
      // nocowboy_change - throttled self-heal of merged-but-unrecorded stages
      const roadmapReconcileAt = new Map<string, number>()
      const ctx = yield* InstanceState.context
      const leaseRoot = ctx.worktree !== "/" ? ctx.worktree : ctx.directory
      // Releasing is scoped to the run this session owns: a pause or a finish
      // must never drop a lease that belongs to another session's run.
      const releaseRunLease = Effect.fnUntraced(function* () {
        // Multi-runner mode has no whole-run lease: the runner registration and
        // its claims are the state to drop when this run pauses or finishes.
        MultiRunner.close(leaseRoot, sessionID)
        const held = WorkspaceLease.owner()
        if (!held || held.sessionID !== sessionID) return
        yield* Effect.promise(() => WorkspaceLease.release(leaseRoot))
      })
      const slog = elog.with({ sessionID })
      let structured: unknown
      let step = 0
      const session = yield* sessions.get(sessionID).pipe(Effect.orDie)

      // Workspace lease: an active roadmap run owns the trunk. Acquiring here
      // (not only in the command handler) covers a run restored after a
      // restart, and a foreign lease pauses this run instead of letting two
      // conductors write the same working tree.
      const runGoal = GoalService.get(sessionID)
      if (runGoal?.roadmap && runGoal.auto) {
        const leaseRoot = ctx.worktree !== "/" ? ctx.worktree : ctx.directory
        const runMode = MultiRunner.modeFromConfig(leaseRoot, (yield* config.get()).multi_runner)
        if (runMode.mode === "multi") {
          // Several interchangeable runners share one queue: none of them takes
          // the whole-run lease, the short trunk writer mutex does that job.
          const opened = yield* Effect.promise(() =>
            MultiRunner.open({ root: leaseRoot, runnerId: sessionID, settings: runMode.settings }),
          )
          if (!opened.ok) {
            const paused = GoalService.setAuto(sessionID, false)
            yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: paused ?? null })
            yield* Effect.logWarning("roadmap run paused: multi-runner mode refused to start", { error: opened.error })
          }
        } else if (runMode.mode === "refused") {
          const paused = GoalService.setAuto(sessionID, false)
          yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: paused ?? null })
          yield* Effect.logWarning("roadmap run paused: multi-runner mode refused to start", { error: runMode.error })
        } else {
          const acquired = yield* Effect.exit(
            Effect.promise(() =>
              WorkspaceLease.acquire({
                root: leaseRoot,
                sessionID,
                ...(runGoal.runId ? { runId: runGoal.runId } : {}),
                worktree: ctx.directory,
              }),
            ),
          )
          if (Exit.isFailure(acquired)) {
            const error = Cause.squash(acquired.cause)
            const text = error instanceof Error ? error.message : String(error)
            const paused = GoalService.setAuto(sessionID, false)
            yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: paused ?? null })
            yield* Effect.logWarning("roadmap run paused: workspace lease is held by another run", { error: text })
          }
        }
      }

      // nocowboy_change: resolve the routed agent ONCE, before the loop. The
      // recorded assistant agent is the canonical name (`build` resolves to
      // `worker`), so both the `routed` guard below and the message we create
      // must compare against the resolved name, not the raw directive token.
      const overrideAgent = input.agentOverride
        ? yield* agents.get(input.agentOverride)
        : undefined

      while (true) {
        yield* status.set(sessionID, { type: "busy" })
        yield* activity.touch(sessionID) // nocowboy_change — step boundary is progress
        yield* slog.info("loop", { step })

        let msgs = yield* MessageV2.filterCompactedEffect(sessionID)
        msgs = NoCowboySessionPromptQueue.scope(sessionID, msgs)
        msgs = NoCowboySessionPrompt.trimBeforeLastSummary(msgs)

        const latest = NoCowboySessionMessageOrder.latest(msgs)
        const { user: lastUser, assistant: lastAssistant, finished: lastFinished, tasks } = latest

        if (!lastUser) throw new Error("No user message found in stream. This should never happen.")

        const lastAssistantMsg = msgs.findLast(
          (msg) => msg.info.role === "assistant" && msg.info.id === lastAssistant?.id,
        )
        const userBeforeAssistant =
          latest.userMessage &&
          latest.assistantMessage &&
          NoCowboySessionMessageOrder.compare(latest.userMessage, latest.assistantMessage) < 0
        const telemetry =
          NoCowboySessionProcessor.extractReviewTelemetry(
            msgs.findLast((m) => m.info.role === "user" && m.info.id === lastUser.id)?.parts ?? [],
          ) ?? NoCowboySessionProcessor.extractSuggestionReviewTelemetry(lastAssistantMsg?.parts ?? [])

        // Some providers return "stop" even when the assistant message contains tool calls.
        // Keep the loop running so tool results can be sent back to the model.
        // Skip provider-executed tool parts — those were fully handled within the
        // provider's stream (e.g. DWS Agent Platform) and don't need a re-loop.
        const hasToolCalls =
          lastAssistantMsg?.parts.some((part) => part.type === "tool" && !part.metadata?.providerExecuted) ?? false

        // nocowboy_change: a routed turn is a NEW turn explicitly requested by
        // the previous agent. The "previous assistant already finished" guards
        // below exist to stop a re-entrant loop() from duplicating a completed
        // turn; without this exemption they fired before the routed turn made
        // its first LLM call, so `#route` never actually switched anything.
        //
        // The exemption is scoped to the START of the routed turn — while the
        // newest assistant message still belongs to the previous agent. Once
        // the routed agent has produced its own step the normal end-of-turn
        // guards apply again, otherwise the loop never terminates.
        const routed =
          overrideAgent !== undefined &&
          lastAssistantMsg?.info.role === "assistant" &&
          lastAssistantMsg.info.agent !== overrideAgent.name

        if (
          !routed &&
          lastAssistant?.finish &&
          hasToolCalls &&
          lastAssistant.parentID === lastUser.id &&
          userBeforeAssistant &&
          NoCowboySessionPrompt.shouldAskPlanFollowup({ messages: msgs, abort: AbortSignal.any([]) })
        ) {
          const action = yield* Effect.promise((signal) =>
            NoCowboySessionPrompt.askPlanFollowup({ sessionID, messages: msgs, abort: signal, question }),
          )
          if (action === "continue") continue
          yield* slog.info("exiting loop")
          break
        }

        if (
          !routed &&
          lastAssistant?.finish &&
          !["tool-calls"].includes(lastAssistant.finish) &&
          !hasToolCalls &&
          lastAssistant.parentID === lastUser.id &&
          userBeforeAssistant
        ) {
          const action = yield* Effect.promise((signal) =>
            NoCowboySessionPrompt.askPlanFollowup({ sessionID, messages: msgs, abort: signal, question }),
          )
          if (action === "continue") continue
          yield* slog.info("exiting loop")
          break
        }

        step++
        if (step === 1)
          yield* title({
            session,
            modelID: lastUser.model.modelID,
            providerID: lastUser.model.providerID,
            history: msgs,
          }).pipe(Effect.ignore, Effect.forkIn(scope))

        // nocowboy_change: a routed turn runs under the routed agent, not the
        // agent from the last user message. Model, variant, system prompt and
        // permission all follow `msg.agent` (processor → llm), so the override
        // resolved above is enough for the whole loop.
        // The routed agent brings its own model; if that model is not available
        // in this environment, fall back to the model on the last user message
        // instead of failing the whole turn.
        const model = overrideAgent?.model
          ? yield* getModel(overrideAgent.model.providerID, overrideAgent.model.modelID, sessionID).pipe(
              Effect.catchCause(() =>
                getModel(lastUser.model.providerID, lastUser.model.modelID, sessionID),
              ),
            )
          : yield* getModel(lastUser.model.providerID, lastUser.model.modelID, sessionID)
        const task = tasks.pop()

        if (task?.type === "subtask") {
          yield* handleSubtask({ task, model, lastUser, sessionID, session, msgs })
          continue
        }

          if (task?.type === "compaction") {
            // An idle compaction may still be generating this marker's
            // summary. Joining it instead of starting a second compaction
            // avoids paying twice and racing two summary assistants.
            if (task.idle === true && (yield* compaction.idleInFlight(sessionID))) {
              yield* compaction.awaitIdle(sessionID)
              continue
            }
            const { markCheckpointOverflow } = yield* Effect.promise(() =>
              import("@/nocowboy/session/checkpoint-saver").then((m) => ({
                markCheckpointOverflow: m.markCheckpointOverflow,
              })),
            )
            yield* Effect.promise(() => markCheckpointOverflow(sessionID, { summary: "compaction-task" }))

            const result = yield* compaction.process({
              messages: msgs,
              parentID: lastUser.id,
              sessionID,
              auto: task.auto,
              overflow: task.overflow,
            })
            // setting ContextOverflowError on the summary message; surface as turn error
            if (result === "stop") {
              closeReasons.set(sessionID, "error")
              break
            }
            continue
          }

          if (
            lastFinished &&
            lastFinished.summary !== true &&
            (yield* compaction.isOverflow({ tokens: lastFinished.tokens, model }))
          ) {
            const guard = NoCowboySessionPrompt.guardCompactionAttempt({
              sessionID,
              attempts: compactionAttempts,
              closeReasons,
              message: lastFinished,
            })
            if (guard.exhausted) {
              // lastFinished is a prior turn's assistant — record exhaustion on the
              // message whose size tipped us past the compaction cap.
              yield* sessions.updateMessage(lastFinished)
              yield* bus.publish(Session.Event.Error, { sessionID, error: guard.error })
              break
            }
            compactionAttempts++
            // Save a checkpoint entry before compaction so the writer can detect
            // coverage gaps from the checkpoint.md timeline.
            yield* Effect.promise(() =>
              import("@/nocowboy/session/checkpoint-saver").then((m) =>
                m.markCheckpointOverflow(sessionID, { summary: "context-overflow" }),
              ),
            )
            yield* compaction.create({ sessionID, agent: lastUser.agent, model: lastUser.model, auto: true })
            continue
          }

        const agent = overrideAgent ?? (yield* agents.get(lastUser.agent))
        if (!agent) {
          const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
          const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
          const error = new NamedError.Unknown({ message: `Agent not found: "${lastUser.agent}".${hint}` })
          yield* bus.publish(Session.Event.Error, { sessionID, error: error.toObject() })
          throw error
        }
        const maxSteps = agent.steps ?? Infinity
        const isLastStep = step >= maxSteps
        msgs = yield* insertReminders({ messages: msgs, agent, session })

        const msg: MessageV2.Assistant = {
          id: MessageID.ascending(),
          parentID: lastUser.id,
          role: "assistant",
          mode: agent.name,
          agent: agent.name,
          variant: overrideAgent?.variant ?? lastUser.model.variant,
          path: { cwd: ctx.directory, root: ctx.worktree },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
          sessionID,
        }
        yield* sessions.updateMessage(msg)

        // nocowboy_change — a stale harness must not keep running an autonomous
        // goal. The lifecycle tools refuse mutations, but a model can still work
        // around a refusal with raw `git` or a hand-edited roadmap. Stop before
        // the next model step, deterministically, and leave a visible reason.
        {
          const halt = Autopilot.staleBuildStop({
            stale: BuildIdentity.staleReason(),
            auto: GoalService.get(sessionID)?.auto === true,
          })
          if (halt.stop) {
            // Latch this process, not the persisted goal: the run stays armed on
            // disk and resumes in the fresh process after the restart.
            Autopilot.markStaleHalt(sessionID)
            const current = GoalService.get(sessionID)
            yield* bus.publish(NoCowboySession.Event.Goal, {
              sessionID,
              goal: current ? { ...current, auto: false } : null,
            })
            yield* sessions.updatePart({
              id: PartID.ascending(),
              messageID: msg.id,
              sessionID,
              type: "text",
              text: halt.text ?? "Stale harness build: run paused.",
            })
            msg.finish = "stop"
            msg.time.completed = Date.now()
            yield* sessions.updateMessage(msg)
            yield* slog.warn("autopilot paused: stale harness build", {})
            break
          }
        }

        // nocowboy_change — self-heal the roadmap even during a long turn.
        // The turn-boundary reconcile never runs while the model keeps making
        // tool calls, which is exactly when a raw `git merge` or a crashed
        // finish leaves code in HEAD that the plan still calls in_progress.
        // Running it at a step boundary turns that into `merged` (never
        // `done`), so the next audit can accept it instead of the run drifting.
        // It runs AFTER the stale check: a stale process must not mutate state.
        {
          const liveGoal = GoalService.get(sessionID)
          if (liveGoal?.auto && liveGoal.roadmap) {
            const last = roadmapReconcileAt.get(sessionID) ?? 0
            if (Date.now() - last >= 60_000) {
              roadmapReconcileAt.set(sessionID, Date.now())
              const root = ctx.worktree !== "/" ? ctx.worktree : ctx.directory
              if (!TaskWorktree.isTaskWorktreeRoot(root, ctx.directory)) {
                const rec = yield* Effect.promise(() => TaskWorktree.reconcile({ root, repair: true }))
                if (rec.repaired.length > 0 || rec.reverted.length > 0 || rec.proven.length > 0) {
                  yield* slog.info("roadmap reconciled at a step boundary", {
                    repaired: rec.repaired,
                    reverted: rec.reverted,
                    proven: rec.proven,
                  })
                }
              }
            }
          }
        }

        // nocowboy_change — finish an approved stage in the harness. `approve`
        // records the reviewer's PASS; the model never has to call finish (and
        // cannot forget). Merges stay serial: one item at a time, roadmap order.
        {
          const liveGoal = GoalService.get(sessionID)
          if (liveGoal?.auto && liveGoal.roadmap) {
            const root = ctx.worktree !== "/" ? ctx.worktree : ctx.directory
            if (!TaskWorktree.isTaskWorktreeRoot(root, ctx.directory)) {
              const summary = yield* Effect.promise(() => Autopilot.readRoadmap(root))
              // An explicit `approve` (a verdict recorded before auto-merge, or a
              // retry after a reported failure) is not finished item by item:
              // it enters the same merge queue as a verdict, so the whole
              // approved batch is verified as ONE rebase stack and merged in
              // roadmap order. The conductor never calls finish per item.
              for (const id of summary.inReview) {
                if (!hasApproval(root, id)) continue
                clearApproval(root, id)
                const queued = AutoMerge.enqueuePending(root, id)
                if (!queued.ok) {
                  yield* slog.warn("auto-merge enqueue failed", { id, error: queued.error })
                }
              }

              // nocowboy_change — auto-merge on PASS. ADR-027: an APPROVED verdict
              // enqueues durably inside the reviewer's tool call; THIS boundary
              // drains the queue (no reviewer fiber owns the merge, so a cancelled
              // reviewer cannot orphan it). A success is a report line (and bumps
              // the goal counter), while a conflict, audit failure, isolated FAIL,
              // rejection or stale verdict is a message the conductor must act on.
              // It also recovers a queue left pending by a crash, with a short wait
              // so a merge in flight is not stalled.
              if (AutoMerge.readPending(root).length > 0) {
                const mergeCfg = yield* config.get()
                const mergeRoadmap = roadmapMetadataFromConfig(mergeCfg)
                // ADR-027: the verdict only enqueues, so this boundary drain owns
                // the merge — it must carry the cross-item batch-review gate the
                // inline drain used. The gate is lazy: a single item, no interaction
                // surface, or a cached verdict spends no token (see wiring.ts).
                const batchReview = yield* Effect.promise(() =>
                  createProjectBatchReviewGate({
                    root,
                    settings: semanticSettingsFromConfig(mergeCfg),
                  }),
                )
                yield* Effect.promise(() =>
                  AutoMerge.drainPending({
                    root,
                    waitMs: 1_000,
                    sessionID,
                    batchReview,
                    ...(mergeRoadmap ? { roadmap: mergeRoadmap } : {}),
                  }),
                )
              }
              const mergeEvents = AutoMerge.takeMergeEvents(root)
              const digest = AutoMerge.digestEvents(root, mergeEvents)
              for (const merged of digest.merged) GoalService.markMerged(sessionID)
              if (digest.text) {
                yield* sessions.updatePart({
                  id: PartID.ascending(),
                  messageID: msg.id,
                  sessionID,
                  type: "text",
                  text: digest.text,
                })
              }

              // nocowboy_change — per-item pipeline. The harness owns each
              // item's stage independently of the batch: a finished worker goes
              // straight to in_review, that item's reviewer runs next, and a
              // second REJECTED verdict blocks the item with the exact finding.
              // The batch stays the selection + width mechanism, never a review
              // barrier. Only compact events reach the conductor; it never polls
              // the roadmap or the worktrees for stage state.
              // ADR-026: activation is explicit project config, not the roadmap.
              const pipelineEnabled = roadmapPipelineFromConfig(yield* config.get())
              const pipeline = yield* Effect.promise(() =>
                ItemPipeline.drive({
                  root,
                  width: roadmapParallel(liveGoal.parallel),
                  enabled: pipelineEnabled,
                  // Entering the reviewer stage is the harness's transition:
                  // `review` commits the worker's worktree and the roadmap
                  // metadata, then the conductor only spawns that item's
                  // reviewer. No model turn decides whether to review.
                  beginReview: (id) => TaskWorktree.review({ root, id }),
                }),
              )
              if (pipeline.error) yield* slog.warn("item pipeline step failed", { error: pipeline.error })
              if (pipeline.blocked.length > 0) {
                yield* slog.warn("item pipeline blocked items after the review budget", { blocked: pipeline.blocked })
              }
              if (pipeline.text) {
                yield* sessions.updatePart({
                  id: PartID.ascending(),
                  messageID: msg.id,
                  sessionID,
                  type: "text",
                  text: pipeline.text,
                })
              }
            }
          }
        }

        const finalize = Effect.gen(function* () {
          if (msg.time.completed) return
          msg.error ??= MessageV2.fromError(new DOMException("Aborted", "AbortError"), {
            providerID: msg.providerID,
            aborted: true,
          })
          msg.time.completed = Date.now()
          yield* sessions.updateMessage(msg)
        })
        const handle = yield* processor
          .create({
            assistantMessage: msg,
            sessionID,
            model,
            telemetry,
            snapshotInitialization: input.snapshotInitialization,
          })
          .pipe(Effect.onInterrupt(() => finalize))

        const outcome: "break" | "continue" = yield* Effect.gen(function* () {
          const lastUserMsg = msgs.findLast((m) => m.info.role === "user")
          const bypassAgentCheck = lastUserMsg?.parts.some((p) => p.type === "agent") ?? false

          const tools = yield* resolveTools({
            agent,
            session,
            model,
            tools: lastUser.tools,
            processor: handle,
            bypassAgentCheck,
            messages: msgs,
          })

          if (lastUser.format?.type === "json_schema") {
            tools["StructuredOutput"] = createStructuredOutputTool({
              schema: lastUser.format.schema,
              onSuccess(output) {
                structured = output
              },
            })
          }

          if (step === 1)
            yield* summary.summarize({ sessionID, messageID: lastUser.id }).pipe(Effect.ignore, Effect.forkIn(scope))

          if (step > 1 && lastFinished) {
            for (const m of msgs) {
              const finishedBeforeMessage =
                latest.finishedMessage && NoCowboySessionMessageOrder.compare(latest.finishedMessage, m) < 0
              if (m.info.role !== "user" || !finishedBeforeMessage) continue
              for (const p of m.parts) {
                if (p.type !== "text" || p.ignored || p.synthetic) continue
                if (!p.text.trim()) continue
                p.text = [
                  "<system-reminder>",
                  "The user sent the following message:",
                  p.text,
                  "",
                  "Please address this message and continue with your tasks.",
                  "</system-reminder>",
                ].join("\n")
              }
            }
          }

          yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: msgs })

          // media strip (keeps outgoing body under the gateway body-size limit
          // even when filterCompacted couldn't trim the pre-summary history).
          NoCowboySessionPrompt.injectEditorContext({ msgs, lastUser, sessionID, cache: envCache })
          msgs = NoCowboySessionPrompt.maybeStripHistoricalMedia(msgs)

          const [skills, env, instructions] = yield* Effect.all([
            sys.skills(agent),
            sys.environment(model, lastUser.editorContext),
            instruction.system(agent.name).pipe(Effect.orDie),
          ])
          // nocowboy_change: a routed turn never sees the directive line as
          // copyable history; the spec body stays as context.
          let modelMsgs = yield* MessageV2.toModelMessagesEffect(
            overrideAgent ? stripHandoffHistory(msgs) : msgs,
            model,
          )
          const size = Buffer.byteLength(JSON.stringify(modelMsgs))
          if (size > REQUEST_PRUNE_BYTES) {
            yield* compaction.prune({ sessionID, reason: "payload-limit" })
            msgs = yield* MessageV2.filterCompactedEffect(sessionID)
            msgs = NoCowboySessionPromptQueue.scope(sessionID, msgs)
            msgs = NoCowboySessionPrompt.trimBeforeLastSummary(msgs)
            yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: msgs })
            NoCowboySessionPrompt.injectEditorContext({ msgs, lastUser, sessionID, cache: envCache })
            msgs = NoCowboySessionPrompt.maybeStripHistoricalMedia(msgs)
            modelMsgs = yield* MessageV2.toModelMessagesEffect(
              overrideAgent ? stripHandoffHistory(msgs) : msgs,
              model,
            )
            const nextSize = Buffer.byteLength(JSON.stringify(modelMsgs))
            if (nextSize > REQUEST_PRUNE_BYTES) log.warn("payload still large after pruning", { size: nextSize })
          }
          // A session can change agents between turns (Tab switch, `#route`).
          // The model sees text only: the previous role's message is still the
          // last thing it could continue, so it answers in that voice and signs
          // itself with the wrong name. Name the role running now.
          const userIndex = msgs.findIndex((m) => m.info.id === lastUser.id)
          const previousAssistant =
            step === 1 && userIndex > 0 ? msgs.slice(0, userIndex).findLast((m) => m.info.role === "assistant") : undefined
          const identity = agentSwitchNotice({
            agent: agent.name,
            previous: previousAssistant?.info.role === "assistant" ? previousAssistant.info.agent : undefined,
          })
          // Static system blocks (instructions, skills) stay in the cacheable
          // prefix; the environment block changes between turns and is passed
          // separately so prompt caching does not cover it.
          const system = [...instructions, ...(skills ? [skills] : []), ...(identity ? [identity] : [])]
          const format = lastUser.format ?? { type: "text" as const }
          if (format.type === "json_schema") system.push(STRUCTURED_OUTPUT_SYSTEM_PROMPT)
          // nocowboy_change: the routed turn's assignment is a synthetic USER
          // message, delivered ONCE — on the hop's first model call. As a
          // system block it sat after a request whose final message was the
          // previous agent's assistant text; a model continues that text
          // instead of answering it and reproduced the task verbatim (the echo
          // bug). A user turn is answered, not continued.
          //
          // It must NOT be re-appended on later steps. The request would then
          // end with the same imperative after the model's own tool result, the
          // agent would read its assignment as brand new and restart the same
          // work forever (`agent.steps` is unset). A normal turn keeps its user
          // message because it is persisted; the routed one is model-only, so
          // step 1 is the single delivery and later steps continue from their
          // tool results exactly like a normal ReAct turn.
          const routedMessages: ModelMessage[] =
            input.routedTask && step === 1
              ? [...modelMsgs, { role: "user", content: renderRoutedTask(input.routedTask) }]
              : modelMsgs
          // ADR-013 no-kill policy: a step does not start while the process is
          // over its memory budget. Wait with backoff and relief instead of
          // letting the launcher SIGTERM the instance mid-tool; the turn keeps
          // its queue slot and resumes when memory recovers. With the default
          // `admission_wait_ms: 0` this waits indefinitely — a slow turn is
          // strictly cheaper than a killed instance.
          // The ceiling is a process setting, so its wait comes from the global
          // config too — not from the project that happens to be active.
          const admissionCfg = (yield* config.getGlobal()).budget
          const admitted = yield* MemoryAdmission.await({
            source: "an LLM step",
            hint: "Next: let the running work drain, close a session, or raise budget.max_rss_mb.",
            // Bounded by default: an unbounded wait on memory that never
            // recovers is the "agent just stopped" symptom (review finding 2).
            limitMs: admissionCfg?.admission_wait_ms ?? MemoryAdmission.DEFAULT_ADMISSION_WAIT_MS,
            notify: ({ refusal, waitedMs }) =>
              bus
                .publish(TuiEvent.ToastShow, {
                  title: "Waiting for memory",
                  message:
                    `${describeMemory(refusal.evaluation)}. Waiting ${Math.round(waitedMs / 1000)}s — ` +
                    `the turn will continue when memory frees up.`,
                  variant: "info",
                  duration: 8000,
                })
                .pipe(Effect.ignore),
          })
          if (!admitted.ok) {
            slog.warn("llm step refused: memory admission wait exhausted", {
              waitedMs: admitted.waitedMs,
              checks: admitted.checks,
              rssMb: admitted.refusal?.evaluation.rssMb,
              limitMb: admitted.refusal?.evaluation.limitMb,
            })
            yield* status.set(sessionID, { type: "idle" })
            // ADR-017: never terminate the product for a resource reason. The step is
            // refused, the turn ends at this boundary, and the session stays alive with
            // its history; the next prompt re-tries admission. The toast above already
            // told the user why nothing started.
            return "break" as const
          }

          const result = yield* handle.process({
            user: lastUser,
            agent,
            permission: NoCowboySessionPrompt.guardPermissions({ agent, session }),
            sessionID,
            parentSessionID: session.parentID,
            system,
            dynamicSystem: env,
            messages: [...routedMessages, ...(isLastStep ? [{ role: "assistant" as const, content: MAX_STEPS }] : [])],
            tools,
            model,
            toolChoice: format.type === "json_schema" ? "required" : undefined,
          })

          // Turn-level stop hook: plugins can block the turn from ending by
          // returning continue:true (deterministic quality gates). Capped at
          // 8 consecutive blocks to avoid infinite loops (Claude Code parity).
          const stop = yield* plugin.trigger(
            "session.stop",
            { sessionID, messageID: handle.message.id, agent: handle.message.agent },
            { continue: false, reason: undefined },
          )
          // Built-in AC verification: goal agents keep working while they own
          // incomplete tasks (acceptance criteria not yet met).
          const acCheck = ACVerificationHook.evaluate({
            sessionID,
            agent: handle.message.agent,
          })
          // Turn-level stop hooks: a plugin `session.stop` hook (or the built-in
          // AC check) may block the turn from ending. `decide` is the pure gate
          // that enforces the ≤8 consecutive-continuation cap.
          const stopDecision = StopHooks.decide({
            stop: { continue: stop.continue, reason: stop.reason },
            ac: acCheck,
            continues: stopHookContinues,
            max: STOP_HOOK_MAX,
          })
          stopHookContinues = stopDecision.count

          if (structured !== undefined) {
            handle.message.structured = structured
            handle.message.finish = handle.message.finish ?? "stop"
            yield* sessions.updateMessage(handle.message)
            return "break" as const
          }

          const finished = handle.message.finish && !["tool-calls", "unknown"].includes(handle.message.finish)
          if (finished && !handle.message.error) {
            if (format.type === "json_schema") {
              handle.message.error = new MessageV2.StructuredOutputError({
                message: "Model did not produce structured output",
                retries: 0,
              }).toObject()
              yield* sessions.updateMessage(handle.message)
              return "break" as const
            }
            if (handle.message.finish === "error") {
              NoCowboySessionProcessor.providerFinishError(handle.message)
              yield* sessions.updateMessage(handle.message)
              closeReasons.set(sessionID, "error")
              return "break" as const
            }
          }

          // Real continuation for the turn-level stop hook. The hook requested
          // another turn, so actually re-enter the loop by injecting a synthetic
          // user message. Without this the counter above would only be logged
          // and the turn would end anyway.
          let stopHookContinued = false
          if (stopDecision.continue && finished && !handle.message.error && result !== "stop") {
            const continuation = StopHooks.buildContinuation({
              sessionID,
              reason: stopDecision.reason,
              turn: stopDecision.count,
              max: STOP_HOOK_MAX,
              previous: {
                agent: agent.name,
                model: {
                  providerID: model.providerID,
                  modelID: model.id,
                  variant: overrideAgent?.variant ?? lastUser.model.variant,
                },
                tools: lastUser.tools,
              },
            })
            yield* sessions.updateMessage(continuation.info)
            yield* sessions.updatePart(continuation.part)
            // The queued synthetic message is hidden by scope() unless it is
            // retargeted as an owned follow-up, so the next turn sees it.
            NoCowboySessionPromptQueue.retarget(sessionID, continuation.info.id)
            stopHookContinued = true
            yield* Effect.logInfo("stop hook continued the turn", {
              reason: stopDecision.reason,
              turn: stopDecision.count,
            })
          }

          // nocowboy_change - Goal judge + autopilot continuation. Evaluated once
          // the model has stopped for this turn.
          // A tool-call step is mid-turn, not a turn boundary: judging there
          // inflates the turn counter and can stop a run mid-ReAct. The judge
          // runs against the fresh transcript so it sees the step it judges
          // (the top-of-loop `msgs` snapshot predates this step).
          const goal = result !== "stop" && finished ? GoalService.get(sessionID) : undefined
          let roadmapBlocked = false
          if (goal) goalBlock: {
            // A stale process must not inject the next turn: the lifecycle tools
            // refuse mutations, and injecting continuations would burn tokens in
            // a stop/inject loop. The latch is cleared by process restart.
            if (Autopilot.isStaleHalted(sessionID)) {
              yield* slog.warn("autopilot continuation suppressed: stale harness build", {})
              break goalBlock
            }
            // A goal persisted by an earlier process is restored here: tell the
            // user once, so a session that keeps working is explained.
            if (isRestoredFromPreviousRun(goal, PROCESS_STARTED_AT) && !restoredGoalNotified.has(sessionID)) {
              restoredGoalNotified.add(sessionID)
              yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: handle.message.id,
                sessionID,
                type: "text",
                text: restoredGoalNotice(goal),
                ignored: true,
              })
            }
            // Deterministic roadmap signal. The default autopilot scope is the
            // whole roadmap, so its completion is decided from docs/roadmap.json
            // — the LLM judge only sees the transcript and can false-positive
            // "met" while later items are still pending (the R01 → R02 stop).
            const roadmapRootForRun = ctx.worktree !== "/" ? ctx.worktree : ctx.directory
            let summary = yield* Effect.promise(() => Autopilot.readRoadmap(roadmapRootForRun))
            // A live run must not keep implementing a plan the human has to
            // repair. A broken roadmap (dependency cycle, unknown status,
            // duplicate/colliding id, malformed verify) is not a soft warning:
            // pause the run and show the exact errors instead of working the
            // wrong item. The command gate does the same before arming.
            if (goal.roadmap) {
              const health = readRoadmapHealth(roadmapRootForRun)
              if (!health.ok) {
                const paused = GoalService.setAuto(sessionID, false)
                yield* releaseRunLease()
                yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: paused ?? null })
                yield* sessions.updatePart({
                  id: PartID.ascending(),
                  messageID: handle.message.id,
                  sessionID,
                  type: "text",
                  text: `${formatRoadmapHealth(health)}\n\nRoadmap run paused: fix these errors, then resume it. Nothing was merged or audited.`,
                  ignored: true,
                })
                yield* Effect.logWarning("roadmap run paused: roadmap health errors", {
                  errors: health.errors.map((issue) => issue.code),
                })
                roadmapBlocked = true
                break goalBlock
              }
            }
            // Completion audit runs BEFORE the completion decision, not after. The last
            // merged item must be checked against the whole roadmap too; ending
            // the run on `roadmapComplete` alone would declare success while the
            // final merge stays unaudited. ensureAuditBase first so a restored or
            // legacy goal has a baseline, then run the audit when one is due.
            GoalService.ensureAuditBase(sessionID, summary.done)
            const auditState = GoalService.get(sessionID) ?? goal
            const auditResult = goal.roadmap
              ? yield* Effect.promise(() =>
                  RoadmapAudit.runIfDue({
                    root: roadmapRootForRun,
                    sessionID,
                    goal: auditState,
                  }),
                )
              : { pending: false, ran: false, text: "" }
            // A passing audit promotes in_review -> done and archives it, so the
            // pre-audit summary is stale by construction. Re-read it before the
            // completion decision, otherwise a successful final audit could
            // never let the run end.
            if (auditResult.ran) {
              summary = yield* Effect.promise(() => Autopilot.readRoadmap(roadmapRootForRun))
            }
            let auditDue = auditResult.pending
            let audit = auditResult.text
            if (auditDue && !audit) {
              audit = Autopilot.auditInstruction({
                pending: true,
                merged: auditState.mergedSinceAudit,
                last: auditState.audit,
                inProgress: summary.inProgress,
              })
            }
            if (Autopilot.runShouldEnd(goal, summary, auditDue)) {
              yield* Effect.logInfo("roadmap complete and audited, stopping autopilot")
              GoalService.clear(sessionID)
              yield* releaseRunLease()
              yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: null })
              return "break" as const
            }
            // ADR-024: the machine frontier is empty and every remaining blocker
            // is escalated. Stopping here is honest; spinning until the turn
            // budget is not, and reporting "done" would be a lie.
            const humanBlocked = Autopilot.humanBlockedStop(summary)
            if (humanBlocked.stop) {
              yield* Effect.logInfo("roadmap run paused: only escalated work remains", {
                sessionID,
                items: humanBlocked.items,
              })
              yield* bus
                .publish(TuiEvent.ToastShow, {
                  title: "Roadmap paused — needs a human",
                  message: humanBlocked.text ?? "Only escalated items remain.",
                  variant: "warning",
                  duration: 15000,
                })
                .pipe(Effect.ignore)
              GoalService.clear(sessionID)
              yield* releaseRunLease()
              yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: null })
              return "break" as const
            }
            // The judge runs for a custom goal, or for a roadmap goal when the
            // roadmap cannot be read (no deterministic signal to trust).
            const useJudge = Autopilot.judgeRequired(goal.roadmap === true, summary)
            // The judge transcript is only needed when the judge runs. Building
            // it is O(history) and used to run every turn even for a roadmap
            // goal, so it is gated to keep the unbounded roadmap run cheap.
            const judgeModelMsgs = useJudge
              ? yield* MessageV2.toModelMessagesEffect(
                  NoCowboySessionPromptQueue.scope(sessionID, yield* MessageV2.filterCompactedEffect(sessionID)),
                  model,
                )
              : []
            // Resolve the real language model for the judge. Passing the
            // Provider.Model metadata (the old `model as any`) made
            // generateObject throw, so a goal could never be judged "met".
            // Skipped entirely when the roadmap decides completion, so a
            // roadmap run never depends on the judge model being reachable.
            const judgeModel = useJudge
              ? yield* provider.getLanguage(model).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
              : undefined
            if (useJudge && !judgeModel) {
              // Structural failure (provider/model cannot be resolved), not a
              // "not met" verdict. Auto-injecting here would spend tokens on a
              // goal that can never be judged satisfied, so the autopilot
              // continuation is suppressed for this turn.
              yield* Effect.logWarning("goal judge model unavailable; autopilot continuation suppressed", {
                sessionID,
              })
            }
            const goalMet = useJudge && judgeModel
              ? yield* Effect.promise(() =>
                  GoalService.evaluate({
                    condition: goal.condition,
                    messages: judgeModelMsgs,
                    model: judgeModel,
                    evidence: evidenceText(progress),
                  }),
                )
              : null
            if (goalMet?.ok || goalMet?.impossible) {
              yield* Effect.logInfo(goalMet?.ok ? "goal met, stopping" : "goal impossible, stopping")
              GoalService.clear(sessionID)
              yield* releaseRunLease()
              yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: null })
              return "break" as const
            }
            if (GoalService.exhausted(sessionID)) {
              yield* Effect.logInfo("goal turn budget exhausted, stopping")
              GoalService.clear(sessionID)
              yield* releaseRunLease()
              yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: null })
              return "break" as const
            }
            GoalService.bumpReact(sessionID)
            // Carry the current roadmap step, progress and the remaining-work
            // checklist on every bump, so the TUI can show which item the run is
            // on and the sidebar can list what is left. `summary` is already read
            // above; a custom goal omits these instead of inventing them.
            // No `?? goal` fallback here: a concurrent /goal clear must publish
            // null (the goal is gone), not resurrect the stale in-memory object.
            const bumped = GoalService.get(sessionID)
            const roadmapInfo =
              goal.roadmap && summary.hasFeatures
                ? {
                    stage: Autopilot.currentStage(summary),
                    done: summary.done,
                    total: summary.total,
                    items: Autopilot.actionItems(summary),
                  }
                : undefined
            yield* bus.publish(NoCowboySession.Event.Goal, {
              sessionID,
              goal: bumped ? (roadmapInfo ? { ...bumped, ...roadmapInfo } : bumped) : null,
            })

            // Deterministic stage gate (+ stall guard): read the roadmap so every
            // continuation says whether a stage is still in progress (finish and
            // get it reviewed first) or whether the next item may start. The
            // stall key tracks actionable roadmap items only for a roadmap goal;
            // a custom judged goal keeps the old in-progress key so its own
            // budget, not the roadmap, decides when it stops.
            let inProgress = summary.inProgress
            const stallKey =
              goal.roadmap && summary.hasFeatures
                ? [...summary.actionable].sort().join(",")
                : [...inProgress].sort().join(",")
            const stall = Autopilot.stallAction({ key: stallKey, previous: autoStages.get(sessionID) })
            autoStages.set(sessionID, { key: stallKey, count: stall.count })

            // Autopilot: the model stopped on its own but the goal is not met.
            // Inject a synthetic continuation so the run keeps going with no
            // human "continue". hasFollowup guards against piling up when the
            // user already queued something newer. A stalled stage (with no
            // progress across many turns) stops the injection instead of burning
            // tokens forever.
            // nocowboy_change - liveness guard for a judged goal. The repository
            // is the only proof that a turn did work: a continuation repeating
            // the same fingerprint is the 2026-11-10 loop (a goal re-sending a
            // task a routed turn had already completed). Roadmap runs are
            // excluded — the roadmap itself bounds and changes them.
            if (goal.auto && goal.roadmap !== true) {
              const measured = collectProgress(leaseRoot)
              const stopGoal = (reason: string, message: string) =>
                Effect.gen(function* () {
                  yield* Effect.logInfo("autopilot liveness stop", { sessionID, reason, head: measured?.head })
                  yield* bus
                    .publish(TuiEvent.ToastShow, { message, variant: "warning", duration: 8000 })
                    .pipe(Effect.ignore)
                  GoalService.clear(sessionID)
                  yield* releaseRunLease()
                  yield* bus.publish(NoCowboySession.Event.Goal, { sessionID, goal: null })
                  return "break" as const
                })
              if (measured) {
                const state = sameProgress(
                  progress ? { fingerprint: progress.fingerprint, count: progressCount } : undefined,
                  measured.fingerprint,
                )
                progress = measured
                progressCount = state.count
                if (state.stalled) {
                  return yield* stopGoal(
                    "stalled: no repo change",
                    `Autopilot stopped: no repository change across ${state.count} turns (HEAD ${measured.head}). The goal is cleared — report the blocker or re-arm it explicitly.`,
                  )
                }
              }
              // The final text lives on the persisted message, not on the
              // processor handle (which carries the info only).
              const persisted = yield* sessions.findMessage(sessionID, (m) => m.info.id === handle.message.id)
              if (Option.isSome(persisted)) recentFinals.push(assistantText(persisted.value))
              if (recentFinals.length > REPEATED_FINAL_LIMIT) recentFinals.shift()
              if (repeatedFinals(recentFinals)) {
                return yield* stopGoal(
                  "stalled: repeated report",
                  "Autopilot stopped: the last turns reported the same state. The goal is cleared.",
                )
              }
              if (
                wallClockExhausted({
                  createdAt: goal.createdAt,
                  now: Date.now(),
                  auto: goal.auto,
                  // The surrounding branch already excluded roadmap goals.
                  roadmap: false,
                })
              ) {
                return yield* stopGoal(
                  "wall clock exhausted",
                  "Autopilot stopped: the goal exceeded its wall-clock budget. The goal is cleared; re-arm it if the work is still needed.",
                )
              }
            }

            // ADR-015 stop-gate: read the open escalations once per boundary and
            // let a blocking P0 halt the continuation (best-effort read).
            const escalationCtx = yield* InstanceState.context
            const boundaryEscalations = yield* Effect.promise(() => readOpenEscalations(escalationCtx.directory))
            if (
              // A stop hook already injected this turn's continuation; do not
              // also inject the goal one, or the loop would start two turns.
              !stopHookContinued &&
              stall.action !== "stop" &&
              // A roadmap goal needs no judge: its stop is deterministic, so it
              // must keep going even when the judge model cannot be resolved.
              (!useJudge || judgeModel) &&
              Autopilot.shouldContinue({
                auto: goal.auto,
                stopped: !!finished,
                blocked: result === "stop",
                // ADR-015 stop-gate: an open blocking P0 waits for a human
                // decision instead of letting the loop burn another step.
                blockingEscalation: hasBlockingEscalation(boundaryEscalations),
                continues: autoContinues,
                // The goal's turn budget is the real autopilot budget; the
                // default AUTO_CONTINUE_MAX only applies when a goal gives none.
                // An unbounded roadmap goal (maxTurns 0) has no cap, but a
                // roadmap goal without a readable roadmap falls back to the
                // per-turn cap so it cannot spin forever.
                max: goal.roadmap && !summary.hasFeatures ? AUTO_CONTINUE_MAX : goal.maxTurns,
                // A prompt queued behind the turn — including behind a handoff
                // chain — is pending USER input: the autopilot must not inject.
                followupPending: NoCowboySessionPromptQueue.hasFollowup(sessionID),
                // A live handoff chain is its own driver for this turn. Injecting
                // here would re-send the goal condition the chain is already
                // executing (the 2026-11-10 loop).
                handoffActive: NoCowboySessionPromptQueue.handoffActive(sessionID),
              })
            ) {
              autoContinues++
              // The audit was already evaluated above (before the completion
              // check); reuse that result so the expensive verifier never runs
              // twice in one turn.
              //
              // A goal cleared during the turn (goal_clear, the session being
              // deleted, a transfer to another window) must stop the loop. The
              // start-of-turn snapshot is stale by definition: falling back to
              // it re-injected work nobody owned (the 2026-11-05 ghost run).
              continuation: {
              const contGoal = GoalService.get(sessionID)
              if (!contGoal) {
                yield* Effect.logInfo("autopilot stopped: goal was cleared during the turn", { sessionID })
                break continuation
              }
              const isolated = goal.roadmap === true && goal.isolate !== false
              // Roadmap runs work in batches: width comes from the goal, and
              // a custom goal is always sequential. The stored value may be
              // absent for a run started by an older build. Parallelism
              // requires isolation — --no-isolate runs sequential whatever the
              // goal stores, because workers without worktrees would overwrite
              // each other in the human's tree.
              const parallel = isolated ? roadmapParallel(goal.parallel) : 1
              // The batch is the set of items that may START now: actionable,
              // dependency-satisfied, in roadmap order, capped by the stored
              // width. In-flight items keep the batch. Width is reported as the
              // real batch size, so a roadmap where every item waits on the
              // previous one gets sequential instructions instead of a batch
              // prompt (and no worktrees for work whose prerequisites are not
              // done — the abort loop that made parallel runs slower).
              // Resume: a task worktree left on disk by an interrupted process
              // is work in flight even when its roadmap row never got marked
              // in_progress (the process died between `worktree start` and the
              // metadata write). It leads the batch; otherwise a restart
              // orphans the half-done item and silently starts the next one.
              let resumableIDs: string[] = []
              let worktreesKnown = false
              if (isolated && !TaskWorktree.isTaskWorktreeRoot(roadmapRootForRun, ctx.directory)) {
                // Reconcile merged-but-unrecorded stages before resuming: a
                // crashed finish must not leave the plan describing stale state.
                // It can also UNDO a false merge (a crash-recovery bug once
                // moved four unfinished tickets to merged because a branch
                // with no commits is trivially an ancestor of HEAD), so the
                // summary must be re-read before the batch is computed.
                yield* Effect.promise(() => TaskWorktree.reconcile({ root: roadmapRootForRun, repair: true }))
                const listed = yield* Effect.promise(() => TaskWorktree.status({ root: roadmapRootForRun }))
                resumableIDs = listed.ok ? listed.items.map((item) => item.id) : []
                worktreesKnown = listed.ok
                summary = yield* Effect.promise(() => Autopilot.readRoadmap(roadmapRootForRun))
                inProgress = summary.inProgress
              }
              // nocowboy_change — durable slot pool. The pool holds the run's
              // concurrency view: a claim is persisted, survives a restart and
              // is never duplicated; a merged/blocked item releases its slot
              // and the next ready item in roadmap order is claimed at once.
              // `Autopilot.batch` stays the admission source: it decides which
              // items are ready (depends_on done) and in what order.
              // A review whose agent spent its retry budget cannot progress on
              // its own. The harness names it first and claims no new item
              // beside it: a stuck review is a blocker, not a free slot.
              const stuckReviews = exhaustedTasks(roadmapRootForRun, [...inProgress, ...summary.inReview])
              const pool = Autopilot.poolBatch({
                root: roadmapRootForRun,
                summary,
                width: parallel,
                inProgress,
                existingWorktrees: resumableIDs,
                ...(worktreesKnown ? { worktreeEvidence: true } : {}),
                stuckReviews,
                fill: !auditDue,
              })
              // An item in flight keeps its row `planned` until it merges, so
              // the roadmap's `in_progress` list cannot be the in-flight set.
              // The pool's active claims are; the continuation names them and
              // never claims a batch the harness did not grant.
              const batch = pool.active
              const width = Math.max(1, batch.length)
              const worktrees: TaskWorktree.TaskWorktreeInfo[] = []
              let worktreeError: string | undefined
              let dirty: string[] = []
              let insideWorktree = false
              // While completion-audit is pending, no NEW work may start, but items
              // already in flight must still finish and merge. Re-attach their
              // worktrees so the continuation carries the directories even when
              // the pending audit suppresses starting a new batch.
              if (isolated && (!auditDue || inProgress.length > 0)) {
                const repoRoot = ctx.worktree !== "/" ? ctx.worktree : ctx.directory
                const alreadyInside = TaskWorktree.isTaskWorktreeRoot(repoRoot, ctx.directory)
                insideWorktree = alreadyInside
                if (!alreadyInside) {
                  // The harness provisions the worktrees — the conductor should
                  // never have to remember a git command. Idempotent: an existing
                  // branch/worktree from an interrupted run is re-attached.
                  // Entering with auditDue is only possible for in-flight items,
                  // so no new work starts while the audit is pending.
                  const metrics = roadmapMetrics(roadmapRootForRun, goal)
                  for (const item of batch) {
                    const prepared = yield* Effect.promise(() =>
                      TaskWorktree.ensure({ root: roadmapRootForRun, id: item, ...(metrics ? { metrics } : {}) }),
                    )
                    if (prepared.ok) worktrees.push(prepared.info)
                    else worktreeError ??= prepared.error
                  }
                  const trunkRoadmap = roadmapMetadataFromConfig(yield* config.get())
                  const changes = yield* Effect.promise(() =>
                    TaskWorktree.trunkChanges(roadmapRootForRun, trunkRoadmap ? { roadmap: trunkRoadmap } : {}),
                  )
                  if (changes.ok) dirty = changes.blocked
                }
              }
              const isolation =
                isolated && (!auditDue || inProgress.length > 0)
                  ? Autopilot.isolationInstruction({
                      enabled: isolated,
                      parallel: width,
                      inProgress,
                      worktrees,
                      ...(worktreeError ? { error: worktreeError } : {}),
                      ...(dirty.length > 0 ? { dirty } : {}),
                      ...(insideWorktree ? { inside: true } : {}),
                      ...(auditDue ? { auditDue: true } : {}),
                    })
                  : ""
              const remediation = Autopilot.remediationInstruction(summary.remediations ?? [])
              // Only the very first continuation of a run carries the long
              // scope+resume briefing. Every later turn — the next ticket, the
              // next batch, a restored run, an audit turn — already has the
              // protocol in context AND receives the harness-resolved batch and
              // worktrees below, so repeating "go re-discover where you are"
              // only spends tokens. A restored run is no exception: poolBatch
              // and isolationInstruction already name the in-flight work.
              const fullBriefing = contGoal.react <= 1
              const continuation = Autopilot.buildContinuation({
                sessionID,
                goal: contGoal,
                evidence: evidenceText(progress),
                // The pool, not the roadmap status column, is the in-flight set.
                inProgress: batch,
                claimed: pool.claimed,
                escalate: stall.action === "escalate",
                parallel: width,
                isolation,
                audit,
                remediation,
                blocked: Autopilot.blockedInstruction(summary),
                inReview: summary.inReview,
                stuckReviews,
                auditDue,
                roadmap: goal.roadmap === true,
                full: fullBriefing,
                previous: {
                  agent: agent.name,
                  model: {
                    providerID: model.providerID,
                    modelID: model.id,
                    variant: overrideAgent?.variant ?? lastUser.model.variant,
                  },
                  tools: lastUser.tools,
                },
              })
              yield* sessions.updateMessage(continuation.info)
              yield* sessions.updatePart(continuation.part)
              // The queued synthetic message is hidden by scope() unless it is
              // retargeted as an owned follow-up, so the next turn sees it.
              NoCowboySessionPromptQueue.retarget(sessionID, continuation.info.id)
              yield* Effect.logInfo("autopilot injected a continuation", { turn: contGoal.react })
              }
            }
          }

          if (roadmapBlocked) return "break" as const
          if (result === "stop") {
            if (handle.message.error) closeReasons.set(sessionID, "error")
            return "break" as const
          }
          if (result === "compact") {
            const guard = NoCowboySessionPrompt.guardCompactionAttempt({
              sessionID,
              attempts: compactionAttempts,
              closeReasons,
              message: handle.message,
            })
            if (guard.exhausted) {
              yield* sessions.updateMessage(handle.message)
              yield* bus.publish(Session.Event.Error, { sessionID, error: guard.error })
              return "break" as const
            }
            compactionAttempts++
            yield* compaction.create({
              sessionID,
              agent: lastUser.agent,
              model: lastUser.model,
              auto: true,
              overflow: !handle.message.finish && handle.compactError?.() !== undefined,
            })
          }
          // instead of starting another LLM step for the now-superseded turn. The
          // current handle.process has fully drained (tokens + inline tool calls) by
          // the time we get here, so nothing is cut off.
          // A queued prompt breaks the step loop so it can take over — but a
          // routed hop chain owns the turn: breaking there cut the routed task
          // off between steps and the handoff was lost. While `handoffActive`
          // the hop keeps its steps; the queued prompt runs right after the
          // chain releases the slot.
          if (NoCowboySessionPromptQueue.hasFollowup(sessionID) && !NoCowboySessionPromptQueue.handoffActive(sessionID)) {
            closeReasons.set(sessionID, "interrupted")
            return "break" as const
          }
          // without a terminal stop_reason (e.g. an Anthropic-style message_delta
          // with stop_reason: null followed immediately by message_stop). Without
          // a finishReason, the loop-exit check at the top of the next iteration
          // sees a falsy `finish` (loaded from storage via filterCompactedEffect)
          // and keeps stepping forever. Default to "unknown" and persist so the
          // regular break condition fires when there are no tool calls. Skipped
          // for the compact path so guardCompactionAttempt can still fill in
          // "error" on exhaustion. Tool-call turns already get "tool-calls" from
          // the AI SDK; even without it, !hasToolCalls keeps the break gated.
          if (result !== "compact" && !handle.message.finish) {
            handle.message.finish = "unknown"
            yield* sessions.updateMessage(handle.message)
          }
          return "continue" as const
        }).pipe(
          Effect.ensuring(instruction.clear(handle.message.id)),
          Effect.onInterrupt(() => finalize),
        )
        if (outcome === "break") break
        continue
      }

      yield* compaction.prune({ sessionID, reason: "normal" }).pipe(Effect.ignore, Effect.forkIn(scope))
      yield* watchIdle(sessionID)
      return yield* lastAssistant(sessionID)
    })

    const loop: (input: LoopInput) => Effect.Effect<MessageV2.WithParts, NotFoundError> = Effect.fn(
      "SessionPrompt.loop",
    )(function* (input: LoopInput) {
      yield* NoCowboySessionPrompt.recoverDanglingAssistant({ sessionID: input.sessionID, status, sessions })
      yield* NoCowboySessionPrompt.recoverProviderFinishError({ sessionID: input.sessionID, status, sessions })
      yield* bus.publish(NoCowboySession.Event.TurnOpen, { sessionID: input.sessionID })
      return yield* Effect.onExit(
        state.ensureRunning(
          input.sessionID,
          lastAssistant(input.sessionID).pipe(Effect.orDie),
          runLoop(input).pipe(Effect.orDie),
        ),
        Effect.fnUntraced(function* (exit) {
          yield* bus.publish(NoCowboySession.Event.TurnClose, {
            sessionID: input.sessionID,
            reason: NoCowboySessionPrompt.resolveCloseReason({
              sessionID: input.sessionID,
              closeReasons,
              exit,
            }),
          })
        }),
      )
    })

    const shell: (input: ShellInput) => Effect.Effect<MessageV2.WithParts, Session.BusyError> = Effect.fn(
      "SessionPrompt.shell",
    )(function* (input: ShellInput) {
      const ready = yield* Latch.make()
      return yield* state.startShell(
        input.sessionID,
        lastAssistant(input.sessionID).pipe(Effect.orDie),
        shellImpl(input, ready),
        ready,
      )
    })

    // Emit a local (non-LLM) assistant message. Command handlers such as /goal
    // and /autopilot answer synchronously, without starting a model turn.
    const emitLocalMessage = Effect.fn("SessionPrompt.emitLocalMessage")(function* (input: {
      sessionID: SessionID
      messageID?: MessageID
      agent: string
      text: string
    }) {
      const msg: MessageV2.Assistant = {
        id: MessageID.ascending(),
        parentID: input.messageID ?? MessageID.ascending(),
        role: "assistant",
        mode: input.agent,
        agent: input.agent,
        path: { cwd: input.sessionID, root: input.sessionID },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: ModelID.make(input.agent),
        providerID: ProviderID.make(input.agent),
        time: { created: Date.now(), completed: Date.now() },
        sessionID: input.sessionID,
      }
      yield* sessions.updateMessage(msg)
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: msg.id,
        sessionID: msg.sessionID,
        type: "text",
        text: input.text,
      })
      return { info: msg, parts: [part] } satisfies MessageV2.WithParts
    })

    const command = Effect.fn("SessionPrompt.command")(function* (input: CommandInput) {
      yield* elog.info("command", { sessionID: input.sessionID, command: input.command, agent: input.agent })
      // The arguments the command template is rendered with. The goal commands
      // may replace them with the real target (see the autopilot/roadmap blocks
      // below) so a no-argument arm still tells the conductor what to work on.
      let commandArguments = input.arguments
      // Live goal state published after a /goal, /autopilot or /roadmap command.
      // Enriched with the current roadmap stage and progress so the TUI
      // indicator can name the step the run is on. Best-effort: an unreadable
      // roadmap omits stage/done/total rather than inventing them.
      const instance = yield* InstanceState.context
      const directory = instance.directory
      // The roadmap lives at the repository root even when the session opened a
      // subdirectory; reading it from `directory` would silently see no features.
      const roadmapRoot = instance.worktree !== "/" ? instance.worktree : instance.directory
      // One deterministic preparation for a new run and a resumed one:
      // reconcile, read the plan and the open worktrees, choose the batch,
      // and attach worktrees. The first turn then starts from facts instead
      // of asking the model to rediscover where the previous process stopped.
      const prepareRoadmap = (goal: NonNullable<ReturnType<typeof GoalService.get>>) =>
        Effect.gen(function* () {
          const isolated = goal.isolate !== false
          const parallel = isolated ? roadmapParallel(goal.parallel) : 1
          const insideWorktree = TaskWorktree.isTaskWorktreeRoot(roadmapRoot, directory)
          let current = yield* Effect.promise(() => Autopilot.readRoadmap(roadmapRoot))
          let items: TaskWorktree.TaskWorktreeInfo[] = []
          let worktreesKnown = false
          if (isolated && !insideWorktree) {
            yield* Effect.promise(() => TaskWorktree.reconcile({ root: roadmapRoot, repair: true }))
            const listed = yield* Effect.promise(() => TaskWorktree.status({ root: roadmapRoot }))
            items = listed.ok ? listed.items : []
            worktreesKnown = listed.ok
            // Reconcile may have undone a false merge or recorded a real one;
            // resume from the corrected plan, not the pre-reconcile snapshot.
            current = yield* Effect.promise(() => Autopilot.readRoadmap(roadmapRoot))
          }
          // The same durable pool the turn boundary uses on resume: it adopts
          // the work already in flight (an open worktree or an in_progress/
          // in_review row) and fills the REMAINING free slots from the ready
          // items immediately. Inherited work occupies its own slots; it never
          // idles the rest of the width (ADR-020).
          // Durable exhaustion, not model prose: an in_review item whose
          // reviewer/worker spent its retry budget stops new claims here.
          const stuckReviews = exhaustedTasks(roadmapRoot, [...current.inProgress, ...current.inReview])
          const pool = Autopilot.poolBatch({
            root: roadmapRoot,
            summary: current,
            width: parallel,
            inProgress: current.inProgress,
            existingWorktrees: items.map((item) => item.id),
            ...(worktreesKnown ? { worktreeEvidence: true } : {}),
            stuckReviews,
          })
          const batch = pool.active
          // Durable runner state, read once per resume: a claim held by a live
          // runner or a merge still sitting in the queue is work in flight that
          // the roadmap statuses alone cannot show.
          const queue = (() => {
            try {
              // One durable read of where the previous process stopped, shared
              // with the audit and finish paths so resume never re-derives it.
              const state = resumeState(roadmapRoot)
              return { pendingMerges: state.pendingMerges, claims: state.claims, liveRunners: state.liveRunners }
            } catch {
              // Queue state is an aid, never a reason to refuse a resume.
              return undefined
            }
          })()
          const worktrees: TaskWorktree.TaskWorktreeInfo[] = []
          let worktreeError: string | undefined
          let dirty: string[] = []
          if (isolated && !insideWorktree) {
            const metrics = roadmapMetrics(roadmapRoot, goal)
            for (const item of batch) {
              const prepared = yield* Effect.promise(() =>
                TaskWorktree.ensure({ root: roadmapRoot, id: item, ...(metrics ? { metrics } : {}) }),
              )
              if (prepared.ok) worktrees.push(prepared.info)
              else worktreeError ??= prepared.error
            }
            const trunkRoadmap = roadmapMetadataFromConfig(yield* config.get())
            const changes = yield* Effect.promise(() =>
              TaskWorktree.trunkChanges(roadmapRoot, trunkRoadmap ? { roadmap: trunkRoadmap } : {}),
            )
            if (changes.ok) dirty = changes.blocked
          }
          const width = Math.max(1, batch.length)
          const isolation = isolated
            ? Autopilot.isolationInstruction({
                enabled: true,
                parallel: width,
                inProgress: current.inProgress,
                worktrees,
                ...(worktreeError ? { error: worktreeError } : {}),
                ...(dirty.length > 0 ? { dirty } : {}),
                ...(insideWorktree ? { inside: true } : {}),
              })
            : Autopilot.isolationInstruction({ enabled: false, parallel: 1, inProgress: current.inProgress, worktrees: [] })
          return {
            roadmap: current,
            items,
            batch,
            claimed: pool.claimed,
            poolWidth: parallel,
            isolation,
            stuckReviews,
            remediation: Autopilot.remediationInstruction(current.remediations ?? []),
            insideWorktree,
            ...(queue ? { queue } : {}),
          }
        })
      const publishGoalState = Effect.fnUntraced(function* () {
        const goal = GoalService.get(input.sessionID)
        if (!goal) {
          yield* bus.publish(NoCowboySession.Event.Goal, { sessionID: input.sessionID, goal: null })
          return
        }
        const stage = yield* Effect.promise(() => Autopilot.goalStage(roadmapRoot, goal))
        yield* bus.publish(NoCowboySession.Event.Goal, {
          sessionID: input.sessionID,
          goal: stage ? { ...goal, ...stage } : goal,
        })
      })
      // nocowboy_change: /goal and /autopilot record their goal synchronously
      // (status/clear answer immediately). A "run" result falls through to the
      // command template so the agent executes the actual work.
      if (input.command === "unlock") {
        const force = input.arguments.trim().split(/\s+/).includes("--force")
        if (!force) {
          return yield* emitLocalMessage({
            sessionID: input.sessionID,
            messageID: input.messageID,
            agent: "auto",
            text: "Usage: /unlock --force — cancels the active roadmap run and then releases the workspace lease. Without --force nothing is changed.",
          })
        }
        const result = yield* Effect.promise(() =>
          WorkspaceLease.forceUnlock(roadmapRoot, (owner) => {
            GoalService.setAuto(owner.sessionID, false)
          }),
        )
        yield* publishGoalState()
        return yield* emitLocalMessage({
          sessionID: input.sessionID,
          messageID: input.messageID,
          agent: "auto",
          text: result.ok
            ? `Workspace lease released (${
                result.stopped === "local"
                  ? "the run was stopped first"
                  : result.stopped === "signal"
                    ? "the owner process was stopped first"
                    : "a stale lock was cleared"
              }).`
            : `Force unlock failed: ${result.error}`,
        })
      }
      if (input.command === "goal") {
        const handled = NoCowboySessionPrompt.handleGoalCommand({
          sessionID: input.sessionID,
          arguments: input.arguments,
        })
        yield* publishGoalState()
        if (handled.kind === "handled") {
          return yield* emitLocalMessage({
            sessionID: input.sessionID,
            messageID: input.messageID,
            agent: "goal",
            text: handled.output,
          })
        }
      }
      if (input.command === "autopilot") {
        const handled = NoCowboySessionPrompt.handleAutopilotCommand({
          sessionID: input.sessionID,
          arguments: input.arguments,
        })
        yield* publishGoalState()
        {
          const held = WorkspaceLease.owner()
          const heldGoal = held ? GoalService.get(held.sessionID) : undefined
          if (held && (!heldGoal?.roadmap || !heldGoal.auto)) {
            yield* Effect.promise(() => WorkspaceLease.release(roadmapRoot))
          }
        }
        if (handled.kind === "handled") {
          return yield* emitLocalMessage({
            sessionID: input.sessionID,
            messageID: input.messageID,
            agent: "autopilot",
            text: handled.output,
          })
        }
        if (handled.arguments !== undefined) commandArguments = handled.arguments
        // /autopilot resume|on|toggle can re-arm a roadmap goal without going
        // through /roadmap. It must get the same health gate and the same
        // deterministic resume state, or it would start from a broken plan.
        const autopilotGoal = GoalService.get(input.sessionID)
        if (autopilotGoal?.roadmap) {
          const health = readRoadmapHealth(roadmapRoot)
          if (!health.ok) {
            GoalService.setAuto(input.sessionID, false)
            yield* publishGoalState()
            return yield* emitLocalMessage({
              sessionID: input.sessionID,
              messageID: input.messageID,
              agent: "autopilot",
              text: `${formatRoadmapHealth(health)}\n\nNothing was started, merged, or audited. Fix the roadmap errors above, then resume the run.`,
            })
          }
          const prepared = yield* prepareRoadmap(autopilotGoal)
          const openEscalations = yield* Effect.promise(() => readOpenEscalations(directory))
          commandArguments = `${commandArguments}\n\n${Autopilot.preflightInstruction({
            health: formatRoadmapHealth(health),
            escalations: openEscalations,
            inProgress: prepared.roadmap.inProgress,
            inReview: prepared.roadmap.inReview,
            merged: prepared.roadmap.merged,
            worktrees: prepared.items, parallel: prepared.poolWidth,
            stuckReviews: prepared.stuckReviews,
            ...(prepared.insideWorktree ? { insideWorktree: true } : {}),
            ...(prepared.queue ? { queue: prepared.queue } : {}),
          })}`
        }
      }
      if (input.command === "roadmap") {
        // "Finish roadmap" is the moment the two-file layout is established:
        // create docs/roadmap-finished.json and move every terminal feature
        // out of the active plan. A project needs nothing but roadmap.json —
        // the harness creates the archive itself. Only terminal features move.
        // Status/stop commands must not create files as a side effect.
        const roadmapArg = input.arguments.trim().split(/\s+/)[0] ?? ""
        const mutating = !["status", "clear", "cancel", "stop", "resume"].includes(roadmapArg)
        const archived = mutating
          ? yield* Effect.sync(() => archiveTerminalFeatures(roadmapRoot, { create: true }))
          : { ok: true as const, moved: 0, backlogFilesMoved: 0, warnings: [] as string[] }
        if (archived.error) {
          yield* Effect.logWarning("roadmap archive on start failed", { error: archived.error })
        } else if (archived.moved > 0) {
          yield* Effect.logInfo("roadmap archive on start", { moved: archived.moved, backlogFilesMoved: archived.backlogFilesMoved })
        }
        // Read the roadmap AFTER the archive, so the conductor and the
        // "nothing left to run" check see only unfinished work.
        let roadmapForCommand = yield* Effect.promise(() => Autopilot.readRoadmap(roadmapRoot))
        // Preflight before the button arms anything: repair a crashed merge,
        // then validate the roadmap. A broken plan (unknown status, dependency
        // cycle, duplicate/colliding id, malformed verify) does not fail on its
        // own — the conductor silently works the wrong item instead. Block here.
        const inspectRoadmap = !["status", "clear", "cancel", "stop"].includes(roadmapArg)
        let healthText = ""
        if (inspectRoadmap && roadmapForCommand.hasFeatures) {
          if (!TaskWorktree.isTaskWorktreeRoot(roadmapRoot, directory)) {
            yield* Effect.promise(() => TaskWorktree.reconcile({ root: roadmapRoot, repair: true }))
            roadmapForCommand = yield* Effect.promise(() => Autopilot.readRoadmap(roadmapRoot))
          }
          const health = readRoadmapHealth(roadmapRoot)
          healthText = formatRoadmapHealth(health)
          if (!health.ok) {
            // A live conductor must not keep working a plan the human has to
            // repair: pause it instead of letting the next synthetic turn run.
            const existing = GoalService.get(input.sessionID)
            if (existing?.roadmap) GoalService.setAuto(input.sessionID, false)
            if (WorkspaceLease.owner()?.sessionID === input.sessionID) {
              yield* Effect.promise(() => WorkspaceLease.release(roadmapRoot))
            }
            yield* publishGoalState()
            return yield* emitLocalMessage({
              sessionID: input.sessionID,
              messageID: input.messageID,
              agent: "autopilot",
              text: `${healthText}\n\nNothing was started, merged, or audited. Fix the roadmap errors above, then press Finish roadmap again.`,
            })
          }
        }
        // A roadmap run is project state (docs/roadmap.json + task worktrees),
        // not session state: when one is already live in another top-level
        // session of this project, "finish roadmap" here means "continue THAT
        // run". Locate it so the handler can hand it over instead of arming a
        // second run and re-sending the whole conductor template.
        const liveRun = yield* Effect.gen(function* () {
          const candidates = GoalService.list()
            // A goal created before this process started cannot have a runner
            // here: its conductor died with the previous process. Treating such
            // a goal as "live" is how a new /roadmap got refused by a run no
            // process was executing (the stale-run report uses the same rule).
            .filter(
              (entry) =>
                entry.goal.roadmap === true &&
                entry.sessionID !== input.sessionID &&
                !isRestoredFromPreviousRun(entry.goal, PROCESS_STARTED_AT),
            )
            .sort((a, b) => b.goal.createdAt - a.goal.createdAt)
          for (const entry of candidates) {
            const session = yield* sessions
              .get(SessionID.make(entry.sessionID))
              .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
            // Subagent sessions are workers, never conductors.
            if (!session || session.parentID) continue
            if (path.resolve(session.directory) !== path.resolve(roadmapRoot)) continue
            const state = yield* status
              .get(session.id)
              .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
            return { sessionID: entry.sessionID, busy: state?.type === "busy" }
          }
          return undefined
        })
        const handled = NoCowboySessionPrompt.handleRoadmapCommand({
          sessionID: input.sessionID,
          arguments: input.arguments,
          hasRoadmap: roadmapForCommand.hasFeatures,
          liveRun,
          ...(archived.ok ? { archived: { moved: archived.moved } } : {}),
        })
        yield* publishGoalState()
        {
          // Take the trunk lease before the first conductor turn: from the
          // moment a run is armed the working tree belongs to it.
          const leaseGoal = GoalService.get(input.sessionID)
          if (leaseGoal?.roadmap && leaseGoal.auto) {
            const runMode = MultiRunner.modeFromConfig(roadmapRoot, (yield* config.get()).multi_runner)
            if (runMode.mode === "refused") {
              const paused = GoalService.setAuto(input.sessionID, false)
              yield* publishGoalState()
              return yield* emitLocalMessage({
                sessionID: input.sessionID,
                messageID: input.messageID,
                agent: "autopilot",
                text: `${runMode.error}\n\nThe run was not started (goal paused). Read-only tools still work.`,
              })
            }
            if (runMode.mode === "multi") {
              const opened = yield* Effect.promise(() =>
                MultiRunner.open({ root: roadmapRoot, runnerId: input.sessionID, settings: runMode.settings }),
              )
              if (!opened.ok) {
                const paused = GoalService.setAuto(input.sessionID, false)
                yield* publishGoalState()
                return yield* emitLocalMessage({
                  sessionID: input.sessionID,
                  messageID: input.messageID,
                  agent: "autopilot",
                  text: `${opened.error}\n\nThe run was not started (goal paused). Read-only tools still work.`,
                })
              }
            } else {
              const acquired = yield* Effect.exit(
                Effect.promise(() =>
                  WorkspaceLease.acquire({
                    root: roadmapRoot,
                    sessionID: input.sessionID,
                    ...(leaseGoal.runId ? { runId: leaseGoal.runId } : {}),
                    worktree: directory,
                  }),
                ),
              )
              if (Exit.isFailure(acquired)) {
                const error = Cause.squash(acquired.cause)
                const paused = GoalService.setAuto(input.sessionID, false)
                yield* publishGoalState()
                return yield* emitLocalMessage({
                  sessionID: input.sessionID,
                  messageID: input.messageID,
                  agent: "autopilot",
                  text: `${error instanceof Error ? error.message : String(error)}\n\nThe run was not started (goal paused). Read-only tools still work.`,
                })
              }
            }
          } else {
            const held = WorkspaceLease.owner()
            if (held) {
              const ownerGoal = GoalService.get(held.sessionID)
              if (!ownerGoal?.roadmap || !ownerGoal.auto) {
                yield* Effect.promise(() => WorkspaceLease.release(roadmapRoot))
              }
            }
          }
        }
        if (handled.kind === "handled") {
          return yield* emitLocalMessage({
            sessionID: input.sessionID,
            messageID: input.messageID,
            agent: "autopilot",
            text: handled.output,
          })
        }
        if (handled.kind === "continue") {
          if (Autopilot.isStaleHalted(input.sessionID)) {
            return yield* emitLocalMessage({
              sessionID: input.sessionID,
              messageID: input.messageID,
              agent: "autopilot",
              text:
                "Stale harness build — this process is older than the binary on disk. " +
                "Restart the harness; the run is still armed and will resume after the restart.",
            })
          }
          // The run was resumed or handed over from another session. Deliver the
          // exact state instead of the 16 KB conductor template: the harness
          // already resolved the roadmap, the in-flight items and the prepared
          // worktrees, so the model must not re-derive them.
          if (handled.transferredFrom) {
            yield* bus.publish(NoCowboySession.Event.Goal, {
              sessionID: SessionID.make(handled.transferredFrom),
              goal: null,
            })
          }
          const goal = GoalService.get(input.sessionID)
          if (goal?.roadmap) {
            GoalService.ensureAuditBase(input.sessionID, roadmapForCommand.done)
            const prepared = yield* prepareRoadmap(goal)
            const openEscalations = yield* Effect.promise(() => readOpenEscalations(directory))
            const preflight = Autopilot.preflightInstruction({
              health: healthText,
              escalations: openEscalations,
              inProgress: prepared.roadmap.inProgress,
              inReview: prepared.roadmap.inReview,
              merged: prepared.roadmap.merged,
              worktrees: prepared.items, parallel: prepared.poolWidth,
              stuckReviews: prepared.stuckReviews,
              ...(prepared.insideWorktree ? { insideWorktree: true } : {}),
              ...(prepared.queue ? { queue: prepared.queue } : {}),
            })
            const text = Autopilot.resumeHandoff({
              condition: goal.condition,
              escalations: openEscalations,
              turn: goal.react,
              maxTurns: goal.maxTurns,
              // In flight is the pool's active claims, not the roadmap's
              // `in_progress` rows: an in-flight item stays `planned` until merge.
              // `claimed` is the same list the pool granted this step, so the
              // continuation can state new work apart from resumed work instead
              // of telling the model to "resume" an item it just claimed.
              inProgress: prepared.batch,
              batch: prepared.claimed,
              claimed: prepared.claimed,
              parallel: prepared.poolWidth,
              isolation: prepared.isolation,
              remediation: prepared.remediation,
              preflight,
              ...(handled.transferredFrom ? { transferredFrom: handled.transferredFrom } : {}),
            })
            yield* publishGoalState()
            return yield* prompt({
              sessionID: input.sessionID,
              messageID: input.messageID,
              agent: "auto",
              parts: [{ type: "text", text }],
            })
          }
          return yield* emitLocalMessage({
            sessionID: input.sessionID,
            messageID: input.messageID,
            agent: "autopilot",
            text: "No roadmap run to continue.",
          })
        }
        if (handled.arguments !== undefined) commandArguments = handled.arguments
        const goal = GoalService.get(input.sessionID)
        if (goal?.roadmap) {
          GoalService.ensureAuditBase(input.sessionID, roadmapForCommand.done)
          const prepared = yield* prepareRoadmap(goal)
          const openEscalations = yield* Effect.promise(() => readOpenEscalations(directory))
          const preflight = Autopilot.preflightInstruction({
            health: healthText,
            escalations: openEscalations,
            inProgress: prepared.roadmap.inProgress,
            inReview: prepared.roadmap.inReview,
            merged: prepared.roadmap.merged,
            worktrees: prepared.items, parallel: prepared.poolWidth,
            stuckReviews: prepared.stuckReviews,
            ...(prepared.insideWorktree ? { insideWorktree: true } : {}),
            ...(prepared.queue ? { queue: prepared.queue } : {}),
          })
          // The first turn of a new run gets the same facts a resumed run does;
          // the conductor never has to rediscover the in-flight work itself.
          commandArguments = `${commandArguments}\n\n${preflight}`
        }
      }
      if (input.command === "project-audit" || input.command === "audit") {
        // Project-audit entry point shared by the TUI action and `/project-audit`
        // (alias `/audit`): the agent pass over the routed cells plus the deterministic scan. The
        // audit writes docs/audit/<date>-project-audit.md itself; this branch
        // never touches the roadmap or the backlog. Model it as a tool part so
        // the chat row shows live progress and Esc cancels it.
        const startedAt = Date.now()
        const msg: MessageV2.Assistant = {
          id: MessageID.ascending(),
          parentID: input.messageID ?? MessageID.ascending(),
          role: "assistant",
          mode: "auto",
          agent: "auto",
          path: { cwd: input.sessionID, root: input.sessionID },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: ModelID.make("auto"),
          providerID: ProviderID.make("auto"),
          time: { created: startedAt },
          sessionID: input.sessionID,
        }
        yield* sessions.updateMessage(msg)
        let live = (input.command === "audit" ? "▶ deprecated alias: use /project-audit (removed after v1.27.0)\n" : "") + "▶ Аудит проекта: подготовка…\n"
        let part: MessageV2.ToolPart = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: input.sessionID,
          type: "tool",
          callID: ulid(),
          tool: "audit",
          state: {
            status: "running",
            input: { action: "full" },
            title: "Аудит проекта",
            metadata: { progress: live, elapsedMs: 0, phase: "audit" },
            time: { start: startedAt },
          },
        })
        let version = 0
        const flush = Effect.fnUntraced(function* () {
          let seen = -1
          while (true) {
            yield* Effect.sleep(Duration.millis(500))
            if (version === seen) continue
            seen = version
            if (part.state.status !== "running") continue
            part = yield* sessions.updatePart({
              ...part,
              state: {
                ...part.state,
                metadata: {
                  ...part.state.metadata,
                  progress: live,
                  elapsedMs: Date.now() - startedAt,
                  phase: "audit",
                },
              },
            })
          }
        })
        const fiber = yield* Effect.forkChild(flush())
        const result: FullAudit.FullAuditReportResult = yield* Effect.promise(async (signal) => {
          try {
            return await FullAudit.runFullAuditReport({
              root: roadmapRoot,
              signal,
              onProgress: (chunk) => {
                live += chunk
                if (live.length > 16_000) live = live.slice(-16_000)
                version++
              },
            })
          } catch (error) {
            return {
              ok: false,
              cancelled: false,
              exitCode: 0,
              findings: 0,
              confirmed: 0,
              hypothesis: 0,
              unchecked: 0,
              layer: "project-audit" as const,
              error: error instanceof Error ? error.message : String(error),
            }
          }
        }).pipe(
          // An interrupted command must not leave a `running` part behind.
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              msg.time.completed = Date.now()
              yield* sessions.updateMessage(msg)
              if (part.state.status === "running") {
                part = yield* sessions.updatePart({
                  ...part,
                  state: {
                    status: "error",
                    input: part.state.input,
                    error: "Аудит проекта отменён пользователем.",
                    metadata: { ...part.state.metadata, progress: live, ok: false, elapsedMs: Date.now() - startedAt },
                    time: { start: part.state.time.start, end: Date.now() },
                  },
                })
              }
            }),
          ),
          Effect.ensuring(Fiber.interrupt(fiber)),
        )
        const elapsedMs = Date.now() - startedAt
        const output = FullAudit.formatFullAuditReportResult(result)
        const finalText = `${live.replace(/\n+$/, "")}\n\n${output}`
        msg.time.completed = Date.now()
        yield* sessions.updateMessage(msg)
        const current = part.state
        if (current.status === "running") {
          part = result.ok
            ? yield* sessions.updatePart({
                ...part,
                state: {
                  status: "completed",
                  input: current.input,
                  output,
                  title: "Аудит проекта",
                  metadata: {
                    progress: finalText,
                    ok: true,
                    elapsedMs,
                    report: result.path,
                    findings: result.findings,
                    confirmed: result.confirmed,
                    hypothesis: result.hypothesis,
                  },
                  time: { start: current.time.start, end: Date.now() },
                },
              })
            : yield* sessions.updatePart({
                ...part,
                state: {
                  status: "error",
                  input: current.input,
                  error: output,
                  metadata: {
                    progress: finalText,
                    ok: false,
                    elapsedMs,
                    cancelled: result.cancelled,
                    ...(result.path ? { report: result.path } : {}),
                  },
                  time: { start: current.time.start, end: Date.now() },
                },
              })
        }
        return { info: msg, parts: [part] } satisfies MessageV2.WithParts
      }
      if (input.command === "completion-audit" || input.command === "roadmap-audit") {
        // Deterministic completion-audit entry point (`/completion-audit`; `/roadmap-audit` alias).
        // The command remains the manual path for a re-run at the same HEAD
        // (for example after a failed audit was fixed without a new commit).
        // It is modelled as a tool part so the chat and the Activity log show
        // the same live output as any other long operation.
        const startedAt = Date.now()
        const msg: MessageV2.Assistant = {
          id: MessageID.ascending(),
          parentID: input.messageID ?? MessageID.ascending(),
          role: "assistant",
          mode: "auto",
          agent: "auto",
          path: { cwd: input.sessionID, root: input.sessionID },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: ModelID.make("auto"),
          providerID: ProviderID.make("auto"),
          time: { created: startedAt },
          sessionID: input.sessionID,
        }
        yield* sessions.updateMessage(msg)
        // `/completion-audit` used to call the low-level runner, which defaults
        // to the FULL whole-archive sweep and promotes merged rows at any point
        // in the plan. Resolve the mode from the plan first: the manual command
        // is the re-run path, not a licence to promote mid-plan.
        const auditSummary = yield* Effect.promise(() => Autopilot.readRoadmap(roadmapRoot))
        const auditDecision = resolveAuditMode({ actionable: auditSummary.actionable })
        // Nothing is requested here, so the resolver never refuses: it either
        // runs the completion sweep (drained) or downgrades to the boundary
        // check and says why.
        const auditMode = auditDecision.ok ? auditDecision.mode : "scoped"
        const auditNote = auditDecision.ok ? auditDecision.note : undefined
        let live = (input.command === "roadmap-audit" ? "▶ deprecated alias: use /completion-audit (removed after v1.27.0)\n" : "") + "▶ Completion audit: подготовка…\n"
        let part: MessageV2.ToolPart = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: input.sessionID,
          type: "tool",
          callID: ulid(),
          tool: "completion_audit",
          state: {
            status: "running",
            input: { action: "run" },
            title: "Completion audit",
            metadata: { progress: live, elapsedMs: 0, phase: "audit" },
            time: { start: startedAt },
          },
        })
        let version = 0
        const flush = Effect.fnUntraced(function* () {
          let seen = -1
          while (true) {
            yield* Effect.sleep(Duration.millis(500))
            if (version === seen) continue
            seen = version
            if (part.state.status !== "running") continue
            part = yield* sessions.updatePart({
              ...part,
              state: {
                ...part.state,
                metadata: {
                  ...part.state.metadata,
                  progress: live,
                  elapsedMs: Date.now() - startedAt,
                  phase: "audit",
                },
              },
            })
          }
        })
        const fiber = yield* Effect.forkChild(flush())
        const result: RoadmapAudit.AuditRun = yield* Effect.promise(async (signal) => {
          try {
            return await RoadmapAudit.run({
              root: roadmapRoot,
              mode: auditMode,
              signal,
              onProgress: (chunk) => {
                live += chunk
                if (live.length > 16_000) live = live.slice(-16_000)
                version++
              },
            })
          } catch (error) {
            return {
              ok: false,
              head: "",
              done: 0,
              total: 0,
              inProgress: [],
              output: "",
              durationMs: Date.now() - startedAt,
              promoted: [],
              returned: [],
              warnings: [],
              error: error instanceof Error ? error.message : String(error),
            }
          }
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              msg.time.completed = Date.now()
              yield* sessions.updateMessage(msg)
              if (part.state.status === "running") {
                part = yield* sessions.updatePart({
                  ...part,
                  state: {
                    status: "error",
                    input: part.state.input,
                    error: "Completion audit отменён пользователем.",
                    metadata: { ...part.state.metadata, progress: live, ok: false, elapsedMs: Date.now() - startedAt },
                    time: { start: part.state.time.start, end: Date.now() },
                  },
                })
              }
            }),
          ),
          Effect.ensuring(Fiber.interrupt(fiber)),
        )
        const elapsedMs = Date.now() - startedAt
        if (!result.error) {
          const goal = GoalService.get(input.sessionID)
          if (goal?.roadmap) {
            GoalService.setAudit(input.sessionID, {
              done: result.done,
              head: result.head,
              ok: result.ok,
              ...(result.command ? { command: result.command } : {}),
              ...(result.interrupted ? { interrupted: true } : {}),
            })
          }
        }
        const output = result.error
          ? `Completion audit недоступен: ${result.error}`
          : [...(auditNote ? [auditNote, ""] : []), RoadmapAudit.formatResult(result, { root: roadmapRoot })].join("\n")
        const finalText = `${live.replace(/\n+$/, "")}\n\n${output}`
        msg.time.completed = Date.now()
        yield* sessions.updateMessage(msg)
        const current = part.state
        if (current.status === "running") {
          part = result.ok
            ? yield* sessions.updatePart({
                ...part,
                state: {
                  status: "completed",
                  input: current.input,
                  output,
                  title: "Completion audit",
                  metadata: {
                    progress: finalText,
                    ok: true,
                    elapsedMs,
                    mode: auditMode,
                    promoted: result.promoted,
                    returned: result.returned,
                    ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
                  },
                  time: { start: current.time.start, end: Date.now() },
                },
              })
            : yield* sessions.updatePart({
                ...part,
                state: {
                  status: "error",
                  input: current.input,
                  error: output,
                  metadata: {
                    progress: finalText,
                    ok: false,
                    elapsedMs,
                    promoted: result.promoted,
                    returned: result.returned,
                    ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
                  },
                  time: { start: current.time.start, end: Date.now() },
                },
              })
        }
        return { info: msg, parts: [part] } satisfies MessageV2.WithParts
      }
      if (input.command === "commit-clean") {
        // One click: stage everything, generate a message, commit. The work is
        // deterministic, but it is *not* instant: the message model call and
        // the repository hooks can take a minute. Model it as a tool part so the
        // chat, the Activity log and both session views render the same live
        // progress, elapsed time and final result.
        const startedAt = Date.now()
        const msg: MessageV2.Assistant = {
          id: MessageID.ascending(),
          parentID: input.messageID ?? MessageID.ascending(),
          role: "assistant",
          mode: "auto",
          agent: "auto",
          path: { cwd: input.sessionID, root: input.sessionID },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: ModelID.make("auto"),
          providerID: ProviderID.make("auto"),
          time: { created: startedAt },
          sessionID: input.sessionID,
        }
        yield* sessions.updateMessage(msg)
        let live = "⟳ Коммит: подготовка…"
        let part: MessageV2.ToolPart = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: input.sessionID,
          type: "tool",
          callID: ulid(),
          tool: "commit",
          state: {
            status: "running",
            input: {},
            title: "Коммит",
            metadata: { progress: live, elapsedMs: 0 },
            time: { start: startedAt },
          },
        })
        let version = 0
        const flush = Effect.fnUntraced(function* () {
          let seen = -1
          while (true) {
            yield* Effect.sleep(Duration.millis(250))
            if (version === seen) continue
            seen = version
            if (part.state.status !== "running") continue
            part = yield* sessions.updatePart({
              ...part,
              state: {
                ...part.state,
                metadata: { ...part.state.metadata, progress: live, elapsedMs: Date.now() - startedAt },
              },
            })
          }
        })
        const fiber = yield* Effect.forkChild(flush())
        // `Effect.promise` hands us an AbortSignal tied to the effect's
        // interruption: Esc/session abort kills the git child instead of
        // leaving a hook running with a frozen progress row.
        const result = yield* Effect.promise(async (signal) => {
          try {
            return await commitWorkingTree(roadmapRoot, {
              signal,
              onProgress: (event) => {
                if (event.phase === "output") {
                  live += event.line
                } else {
                  live += `${live.endsWith("\n") ? "" : "\n"}${event.line}\n`
                }
                version++
              },
            })
          } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : String(error) }
          }
        }).pipe(
          // An interrupted command must not leave a `running` part behind: the
          // 2026-11-04 incident showed a tool row frozen for 67 minutes.
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              msg.time.completed = Date.now()
              yield* sessions.updateMessage(msg)
              if (part.state.status === "running") {
                part = yield* sessions.updatePart({
                  ...part,
                  state: {
                    status: "error",
                    input: part.state.input,
                    error: "Коммит отменён пользователем.",
                    metadata: { ...part.state.metadata, progress: live, ok: false, elapsedMs: Date.now() - startedAt },
                    time: { start: part.state.time.start, end: Date.now() },
                  },
                })
              }
            }),
          ),
          Effect.ensuring(Fiber.interrupt(fiber)),
        )
        const elapsedMs = Date.now() - startedAt
        const finalText = `${live.replace(/\n+$/, "")}\n\n${result.message}`
        msg.time.completed = Date.now()
        yield* sessions.updateMessage(msg)
        const current = part.state
        if (current.status === "running") {
          part = result.ok
            ? yield* sessions.updatePart({
                ...part,
                state: {
                  status: "completed",
                  input: current.input,
                  output: result.message,
                  title: "Коммит",
                  metadata: { progress: finalText, ok: true, elapsedMs, ...(result.sha ? { sha: result.sha } : {}), ...(result.files ? { files: result.files } : {}) },
                  time: { start: current.time.start, end: Date.now() },
                },
              })
            : yield* sessions.updatePart({
                ...part,
                state: {
                  status: "error",
                  input: current.input,
                  error: result.message,
                  metadata: { progress: finalText, ok: false, elapsedMs },
                  time: { start: current.time.start, end: Date.now() },
                },
              })
        }
        return { info: msg, parts: [part] } satisfies MessageV2.WithParts
      }
      if (input.command === "schedule") {
        // Deterministic: scheduling is a data operation, not a model turn.
        // The command handler in the TUI and `nocowboy schedule` share one
        // implementation; a failure is reported as text, never a silent no-op.
        const handled = yield* Effect.promise(async () => {
          const { handleScheduleCommand } = await import("@/nocowboy/scheduler/command")
          return handleScheduleCommand(input.arguments)
        })
        return yield* emitLocalMessage({
          sessionID: input.sessionID,
          messageID: input.messageID,
          agent: "auto",
          text: handled.output,
        })
      }
      if (input.command === "workspace.import-backlog") {
        // Human intent first, before any filesystem read: the token is minted by
        // the toolbar dialog and lives in this process's memory. An agent (or an
        // SDK caller) can send this command, but cannot mint the approval, so the
        // request is refused and the trunk stays untouched.
        const request = parseBacklogImportRequest(input.arguments)
        if (!consumeBacklogImportApproval(request.approval, formatBacklogScope(request.scope))) {
          return yield* emitLocalMessage({
            sessionID: input.sessionID,
            messageID: input.messageID,
            agent: "auto",
            text: [
              `${BACKLOG_IMPORT_REJECTION}: no human approval for this import.`,
              "docs/backlog/ is a human inbox — it moves into docs/roadmap.json only when a person confirms the import control in the toolbar and chooses a unit.",
            ].join("\n"),
          })
        }
        const lease = WorkspaceLease.peek(roadmapRoot)
        if (lease.held && !WorkspaceLease.heldByThisProcess(roadmapRoot)) {
          const owner = lease.owner
          return yield* emitLocalMessage({
            sessionID: input.sessionID,
            messageID: input.messageID,
            agent: "auto",
            text: [
              `${BACKLOG_IMPORT_REJECTION}: the trunk belongs to an active roadmap run.`,
              owner ? `owner session ${owner.sessionID}${owner.runId ? ` · run ${owner.runId}` : ""} · pid ${owner.pid}` : "",
              "Stop the run, or run /unlock --force to cancel it and release the lease.",
            ]
              .filter(Boolean)
              .join("\n"),
          })
        }
        // Internal RPC for the import button — deliberately NOT a registered
        // slash command: the toolbar is its only entry point (the CLI keeps
        // `nocowboy roadmap import`). The import must work without explaining
        // anything to the model: read the human backlog, append planned
        // features to docs/roadmap.json, and answer with a deterministic summary.
        // The toolbar menu asks which unit to import (all / root files / one
        // release folder) — there is no "import everything by default" path.
        const result = importBacklog(roadmapRoot, request.scope)
        const text = [formatImportResult(result)]
        if (result.ok && result.added > 0) {
          const regenerated = regenerateRoadmapDocs(roadmapRoot)
          if (!regenerated.ok) text.push("", `Warning: roadmap docs were not regenerated: ${regenerated.error}`)
          const commit = commitBacklogImport(roadmapRoot, result.movedSources)
          if (commit.error) text.push("", `Warning: the ingestion was not committed: ${commit.error}`)
        }
        return yield* emitLocalMessage({
          sessionID: input.sessionID,
          messageID: input.messageID,
          agent: "auto",
          text: text.join("\n"),
        })
      }
      const cmd = yield* commands.get(input.command)
      if (!cmd) {
        const available = (yield* commands.list()).map((c) => c.name)
        const hint = available.length ? ` Available commands: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Command not found: "${input.command}".${hint}` })
        yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }
      const agentName = cmd.agent ?? input.agent

      const raw = input.arguments.match(argsRegex) ?? []
      const args = raw.map((arg) => arg.replace(quoteTrimRegex, ""))
      const templateCommand = yield* Effect.promise(async () => cmd.template)

      const placeholders = templateCommand.match(placeholderRegex) ?? []
      let last = 0
      for (const item of placeholders) {
        const value = Number(item.slice(1))
        if (value > last) last = value
      }

      const withArgs = templateCommand.replaceAll(placeholderRegex, (_, index) => {
        const position = Number(index)
        const argIndex = position - 1
        if (argIndex >= args.length) return ""
        if (position === last) return args.slice(argIndex).join(" ")
        return args[argIndex]
      })
      const usesArgumentsPlaceholder = templateCommand.includes("$ARGUMENTS")
      let template = withArgs.replaceAll("$ARGUMENTS", commandArguments)

      if (placeholders.length === 0 && !usesArgumentsPlaceholder && commandArguments.trim()) {
        template = template + "\n\n" + commandArguments
      }

      const shellMatches = ConfigMarkdown.shell(template)
      if (shellMatches.length > 0) {
        const cfg = yield* config.get()
        const sh = Shell.preferred(cfg.shell)
        const results = yield* CommandTimeout.texts(
          shellMatches.map(([, cmd]) => cmd),
          sh,
        ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
        let index = 0
        template = template.replace(bashRegex, () => results[index++])
      }
      template = template.trim()

      const taskModel = yield* Effect.gen(function* () {
        if (cmd.model) return Provider.parseModel(cmd.model)
        if (cmd.agent) {
          const cmdAgent = yield* agents.get(cmd.agent)
          if (cmdAgent?.model) return cmdAgent.model
        }
        if (input.model) return Provider.parseModel(input.model)
        return yield* currentModel(input.sessionID)
      })

      yield* getModel(taskModel.providerID, taskModel.modelID, input.sessionID)

      const agent = agentName ? yield* agents.get(agentName) : yield* agents.defaultInfo()
      if (!agent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      const templateParts = yield* resolvePromptParts(template)
      NoCowboySessionProcessor.markReviewTelemetry(templateParts, input.command)
      const isSubtask = (agent.mode === "subagent" && cmd.subtask !== false) || cmd.subtask === true
      const parts = isSubtask
        ? [
            {
              type: "subtask" as const,
              agent: agent.name,
              description: cmd.description ?? "",
              command: input.command,
              model: { providerID: taskModel.providerID, modelID: taskModel.modelID },
              prompt: templateParts.find((y) => y.type === "text")?.text ?? "",
            },
          ]
        : [...templateParts, ...(input.parts ?? [])]

      const userAgent = isSubtask ? (input.agent ?? (yield* agents.defaultInfo()).name) : agent.name
      const userModel = isSubtask
        ? input.model
          ? Provider.parseModel(input.model)
          : yield* currentModel(input.sessionID)
        : taskModel

      yield* plugin.trigger(
        "command.execute.before",
        { command: input.command, sessionID: input.sessionID, arguments: input.arguments },
        { parts },
      )

      const result = yield* prompt({
        sessionID: input.sessionID,
        messageID: input.messageID,
        model: userModel,
        agent: userAgent,
        parts,
        variant: input.variant,
        snapshotInitialization: input.snapshotInitialization,
      })
      yield* bus.publish(Command.Event.Executed, {
        name: input.command,
        sessionID: input.sessionID,
        arguments: input.arguments,
        messageID: result.info.id,
      })
      return result
    })

    return Service.of({
      cancel,
      prompt,
      loop: (input) => loop(input).pipe(Effect.orDie),
      shell,
      command,
      resolvePromptParts,
    })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer
    .pipe(
      Layer.provide(SessionRunState.defaultLayer),
      Layer.provide(SessionStatus.defaultLayer),
      Layer.provide(SessionCompaction.defaultLayer),
      Layer.provide(SessionProcessor.defaultLayer),
      Layer.provide(Command.defaultLayer),
      Layer.provide(Permission.defaultLayer),
      Layer.provide(Question.defaultLayer),
      Layer.provide(MCP.defaultLayer),
      Layer.provide(LSP.defaultLayer),
      Layer.provide(ToolRegistry.defaultLayer),
      Layer.provide(Truncate.defaultLayer),
    )
    .pipe(
      Layer.provide(Provider.defaultLayer),
      Layer.provide(Config.defaultLayer),
      Layer.provide(Instruction.defaultLayer),
      Layer.provide(AppFileSystem.defaultLayer),
      Layer.provide(Plugin.defaultLayer),
      Layer.provide(Session.defaultLayer),
      Layer.provide(SessionRevert.defaultLayer),
      Layer.provide(SessionSummary.defaultLayer),
      Layer.provide(Image.defaultLayer),
      Layer.provide(
        Layer.mergeAll(
          EventV2Bridge.defaultLayer,
          Agent.defaultLayer,
          SystemPrompt.defaultLayer,
          LLM.defaultLayer,
          Reference.defaultLayer,
          Bus.layer,
          CrossSpawnSpawner.defaultLayer,
          RuntimeFlags.defaultLayer,
          Activity.defaultLayer, // nocowboy_change
        ),
      ),
    ),
)
const ModelRef = Schema.Struct({
  providerID: ProviderID,
  modelID: ModelID,
})

export const PromptInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  model: Schema.optional(ModelRef),
  agent: Schema.optional(Schema.String),
  noReply: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)).annotate({
    description:
      "@deprecated tools and permissions have been merged, you can set permissions on the session itself now",
  }),
  format: Schema.optional(MessageV2.Format),
  system: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
  snapshotInitialization: Schema.optional(Schema.Literal("wait")).annotate({
    description: "Wait silently if snapshot initialization is slow instead of asking the user.",
  }),
  editorContext: Schema.optional(MessageV2.EditorContext),
  parts: Schema.Array(
    Schema.Union([
      MessageV2.TextPartInput,
      MessageV2.FilePartInput,
      MessageV2.AgentPartInput,
      MessageV2.SubtaskPartInput,
    ]).annotate({ discriminator: "type" }),
  ),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
// `z.discriminatedUnion` erases the discriminated members' shapes back to
// `{}` when walked from the generic `z.ZodType` input. Restore the precise
// `parts` type from the exported Schema input types so callers see a proper
// tagged union.
type PartInputUnion =
  | MessageV2.TextPartInput
  | MessageV2.FilePartInput
  | MessageV2.AgentPartInput
  | MessageV2.SubtaskPartInput
export type PromptInput = Omit<Schema.Schema.Type<typeof PromptInput>, "parts" | "editorContext"> & {
  parts: PartInputUnion[]
  editorContext?: MessageV2.EditorContext
}

export class LoopInput extends Schema.Class<LoopInput>("SessionPrompt.LoopInput")({
  sessionID: SessionID,
  snapshotInitialization: Schema.optional(Schema.Literal("wait")),
  // nocowboy_change: `#route: <agent>` hands the current turn to another agent.
  // The loop otherwise resolves the agent from the last user message, so a route
  // directive that only restarted the loop silently kept the original agent.
  agentOverride: Schema.optional(Schema.String),
  // nocowboy_change: the handoff context delivered to the routed turn as a
  // per-turn system block. A routed turn creates no user message, so without
  // this the target agent had no assignment of its own.
  routedTask: Schema.optional(Schema.String),
}) {
  static readonly zod = zod(this)
}

export const ShellInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  agent: Schema.String,
  model: Schema.optional(ModelRef),
  command: Schema.String,
})
export type ShellInput = Schema.Schema.Type<typeof ShellInput>

export const CommandInput = Schema.Struct({
  messageID: Schema.optional(MessageID),
  sessionID: SessionID,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  arguments: Schema.String,
  command: Schema.String,
  variant: Schema.optional(Schema.String),
  snapshotInitialization: Schema.optional(Schema.Literal("wait")).annotate({
    description: "Wait silently if snapshot initialization is slow instead of asking the user.",
  }),
  // Inlined (no identifier annotation) to keep the original SDK output — the
  // PromptInput call site below references FilePartInput by ref via the
  // Schema export in message-v2.ts.
  parts: Schema.optional(
    Schema.Array(
      Schema.Union([
        Schema.Struct({
          id: Schema.optional(PartID),
          type: Schema.Literal("file"),
          mime: Schema.String,
          filename: Schema.optional(Schema.String),
          url: Schema.String,
          source: Schema.optional(MessageV2.FilePartSource),
        }),
      ]).annotate({ discriminator: "type" }),
    ),
  ),
})
export type CommandInput = Schema.Schema.Type<typeof CommandInput>

/** @internal Exported for testing */
export function createStructuredOutputTool(input: {
  schema: Record<string, any>
  onSuccess: (output: unknown) => void
}): AITool {
  // Remove $schema property if present (not needed for tool input)
  const { $schema: _, ...toolSchema } = input.schema

  return tool({
    description: STRUCTURED_OUTPUT_DESCRIPTION,
    inputSchema: jsonSchema(toolSchema as JSONSchema7),
    async execute(args) {
      // AI SDK validates args against inputSchema before calling execute()
      input.onSuccess(args)
      return {
        output: "Structured output captured successfully.",
        title: "Structured Output",
        metadata: { valid: true },
      }
    },
    toModelOutput({ output }) {
      return {
        type: "text",
        value: output.output,
      }
    },
  })
}
const bashRegex = /!`([^`]+)`/g
// Match [Image N] as single token, quoted strings, or non-space sequences
const argsRegex = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const placeholderRegex = /\$(\d+)/g
const quoteTrimRegex = /^["']|["']$/g

export * as SessionPrompt from "./prompt"
