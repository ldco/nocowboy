import { Cause, Deferred, Effect, Exit, Layer, Context, Scope } from "effect"
import * as Stream from "effect/Stream"
import { Agent } from "@/agent/agent"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { EffectBridge } from "@/effect/bridge"
import type { StallInfo } from "@/nocowboy/session/stream-idle"
import { ToolCancellation } from "@/nocowboy/session/tool-cancellation" // nocowboy_change - a live tool owns its final state
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { Snapshot } from "@/snapshot"
import * as Session from "./session"
import { LLM } from "./llm"
import { MessageV2 } from "./message-v2"
import { Image } from "@/image/image"
import { isOverflow } from "./overflow"
import { PartID } from "./schema"
import type { SessionID } from "./schema"
import { SessionRetry } from "./retry"
import { SessionStatus } from "./status"
import { SessionSummary } from "./summary"
import type { Provider } from "@/provider/provider"
import { Question } from "@/question"
import { NoCowboySessionProcessor, type ReviewTelemetry } from "@/nocowboy/session/processor"
import { NoCowboySessionOverflow } from "@/nocowboy/session/overflow"
import { Suggestion } from "@/nocowboy/suggestion"
import { Activity } from "@/nocowboy/session/activity" // nocowboy_change
import { ToolBusy } from "@/nocowboy/session/tool-busy" // nocowboy_change - idle watchdog vs in-flight tools
import { errorMessage } from "@/util/error"
import * as Log from "@nocowboy/core/util/log"
import { isRecord } from "@/util/record"
import { EventV2 } from "@nocowboy/core/event"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionEvent } from "@nocowboy/core/session-event"
import { ModelV2 } from "@nocowboy/core/model"
import { ProviderV2 } from "@nocowboy/core/provider"
import * as DateTime from "effect/DateTime"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { InstanceRef } from "@/effect/instance-ref"
import { classifyDevTurn, recordDevTurn, type DevModeTurnSignals } from "@/nocowboy/session-metrics"
import { NoCowboySessionPromptQueue } from "@/nocowboy/session/prompt-queue"
import {
  buildCorrection,
  classifyMalformedToolCall,
  malformedToolCallData,
  nextCorrection,
  resetCorrections,
  type MalformedToolCall,
} from "./toolcall-recovery"

const DOOM_LOOP_THRESHOLD = 3
const log = Log.create({ service: "session.processor" })

export type Result = "compact" | "stop" | "continue"

export type Event = LLM.Event

export interface Handle {
  readonly message: MessageV2.Assistant
  readonly updateToolCall: (
    toolCallID: string,
    update: (part: MessageV2.ToolPart) => MessageV2.ToolPart,
  ) => Effect.Effect<MessageV2.ToolPart | undefined>
  readonly completeToolCall: (
    toolCallID: string,
    output: {
      title: string
      metadata: Record<string, any>
      output: string
      attachments?: MessageV2.FilePart[]
    },
  ) => Effect.Effect<void>
  readonly process: (streamInput: LLM.StreamInput) => Effect.Effect<Result>
  readonly compactError?: () => ReturnType<typeof MessageV2.ContextOverflowError.prototype.toObject> | undefined
}

type Input = {
  assistantMessage: MessageV2.Assistant
  sessionID: SessionID
  model: Provider.Model
  telemetry?: ReviewTelemetry
  snapshotInitialization?: "wait"
}

export interface Interface {
  readonly create: (input: Input) => Effect.Effect<Handle>
}

type ToolCall = {
  partID: MessageV2.ToolPart["id"]
  messageID: MessageV2.ToolPart["messageID"]
  sessionID: MessageV2.ToolPart["sessionID"]
  done: Deferred.Deferred<void>
}

interface ProcessorContext extends Input {
  toolcalls: Record<string, ToolCall>
  shouldBreak: boolean
  snapshot: string | undefined
  blocked: boolean
  needsCompaction: boolean
  compactionError: ReturnType<typeof MessageV2.ContextOverflowError.prototype.toObject> | undefined
  currentText: MessageV2.TextPart | undefined
  reasoningMap: Record<string, MessageV2.ReasoningPart>
  stepStart: number
  step: { reasoning: boolean; text: boolean; tool: boolean }
  dev: DevTurnTrack
  /** Valid (fully parsed) tool calls observed in this assistant message. */
  validCalls: number
  /** Malformed tool-call evidence for this assistant message. */
  malformed?: MalformedToolCall
  /** True when the failure came from the stream normalizer, not step signals. */
  explicitMalformed: boolean
  /** Outcome decided by the self-correct handler. */
  selfCorrect?: "continue" | "stop"
}

/**
 * Per-step tool-call evidence for developer mode. Reset on every `start-step`
 * so an Effect-level retry starts from a clean slate.
 */
type DevTurnTrack = {
  starts: number
  results: number
  denied: number
  calls: Record<string, { tool: string; invalid: boolean }>
  failed: Set<string>
  parseErrors: { callID: string; tool?: string; error: string }[]
}

function newDevTurnTrack(): DevTurnTrack {
  return { starts: 0, results: 0, denied: 0, calls: {}, failed: new Set(), parseErrors: [] }
}

function devTurnSignals(track: DevTurnTrack): DevModeTurnSignals {
  const calls = Object.values(track.calls)
  return {
    starts: track.starts,
    calls: calls.length,
    invalidCalls: calls.filter((call) => call.invalid).length,
    failedCalls: Array.from(track.failed).filter((id) => !track.calls[id]?.invalid).length,
    results: track.results,
    denied: track.denied,
  }
}

type StreamEvent = Event

export class Service extends Context.Service<Service, Interface>()("@nocowboy/SessionProcessor") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const session = yield* Session.Service
    const config = yield* Config.Service
    const bus = yield* Bus.Service
    const snapshot = yield* Snapshot.Service
    const agents = yield* Agent.Service
    const llm = yield* LLM.Service
    const permission = yield* Permission.Service
    const plugin = yield* Plugin.Service
    const summary = yield* SessionSummary.Service
    const scope = yield* Scope.Scope
    const status = yield* SessionStatus.Service
    const image = yield* Image.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const activity = yield* Activity.Service // nocowboy_change

    const create = Effect.fn("SessionProcessor.create")(function* (input: Input) {
      // Pre-capture snapshot before the LLM stream starts. The AI SDK
      // may execute tools internally before emitting start-step events,
      // so capturing inside the event handler can be too late.
      const initialSnapshot = yield* snapshot.track({
        sessionID: input.sessionID,
        messageID: input.assistantMessage.id,
        snapshotInitialization: input.snapshotInitialization,
      })
      const ctx: ProcessorContext = {
        assistantMessage: input.assistantMessage,
        sessionID: input.sessionID,
        model: input.model,
        toolcalls: {},
        shouldBreak: false,
        snapshot: initialSnapshot,
        blocked: false,
        needsCompaction: false,
        compactionError: undefined,
        currentText: undefined,
        reasoningMap: {},
        telemetry: input.telemetry,
        stepStart: 0,
        step: { reasoning: false, text: false, tool: false },
        dev: newDevTurnTrack(),
        validCalls: 0,
        malformed: undefined,
        explicitMalformed: false,
        selfCorrect: undefined,
      }
      let aborted = false
      const ac = new AbortController()
      const slog = log.clone().tag("session.id", input.sessionID).tag("messageID", input.assistantMessage.id)

      const parse = (e: unknown) =>
        MessageV2.fromError(e, {
          providerID: input.model.providerID,
          aborted,
        })

      const settleToolCall = Effect.fn("SessionProcessor.settleToolCall")(function* (toolCallID: string) {
        const done = ctx.toolcalls[toolCallID]?.done
        delete ctx.toolcalls[toolCallID]
        if (done) yield* Deferred.succeed(done, undefined).pipe(Effect.ignore)
      })

      const readToolCall = Effect.fn("SessionProcessor.readToolCall")(function* (toolCallID: string) {
        const call = ctx.toolcalls[toolCallID]
        if (!call) return
        const part = yield* session.getPart({
          partID: call.partID,
          messageID: call.messageID,
          sessionID: call.sessionID,
        })
        if (!part || part.type !== "tool") {
          delete ctx.toolcalls[toolCallID]
          return
        }
        return { call, part }
      })

      const reconcile = Effect.fn("SessionProcessor.reconcileCost")(function* () {
        const fresh = yield* MessageV2.get({
          sessionID: ctx.assistantMessage.sessionID,
          messageID: ctx.assistantMessage.id,
        }).pipe(Effect.catchTag("NotFoundError", () => Effect.void))
        if (fresh?.info.role !== "assistant") return
        if (fresh.info.cost <= ctx.assistantMessage.cost) return
        ctx.assistantMessage.cost = fresh.info.cost
      })

      const updateToolCall = Effect.fn("SessionProcessor.updateToolCall")(function* (
        toolCallID: string,
        update: (part: MessageV2.ToolPart) => MessageV2.ToolPart,
      ) {
        const match = yield* readToolCall(toolCallID)
        if (!match) return
        const part = yield* session.updatePart(update(match.part))
        ctx.toolcalls[toolCallID] = {
          ...match.call,
          partID: part.id,
          messageID: part.messageID,
          sessionID: part.sessionID,
        }
        return part
      })

      const completeToolCall = Effect.fn("SessionProcessor.completeToolCall")(function* (
        toolCallID: string,
        output: {
          title: string
          metadata: Record<string, any>
          output: string
          attachments?: MessageV2.FilePart[]
        },
      ) {
        yield* activity.touch(ctx.sessionID) // nocowboy_change
        const match = yield* readToolCall(toolCallID)
        if (!match || match.part.state.status !== "running") return
        yield* session.updatePart({
          ...match.part,
          state: {
            status: "completed",
            input: match.part.state.input,
            output: output.output,
            metadata: output.metadata,
            title: output.title,
            time: { start: match.part.state.time.start, end: Date.now() },
            attachments: output.attachments,
          },
        })
        if (match.part.tool === "suggest") {
          ctx.telemetry = NoCowboySessionProcessor.suggestionReviewTelemetry(output.metadata) ?? ctx.telemetry
        }
        yield* settleToolCall(toolCallID)
      })

      const failToolCall = Effect.fn("SessionProcessor.failToolCall")(function* (toolCallID: string, error: unknown) {
        yield* activity.touch(ctx.sessionID) // nocowboy_change
        const match = yield* readToolCall(toolCallID)
        if (!match) return false
        // The execution layer may already have persisted a terminal state
        // (`timed_out`). Do not overwrite it with a generic error, but DO settle
        // the call: otherwise finalize treats it as still running and overwrites
        // the typed timeout (incident 2026-11-04).
        if (match.part.state.status !== "running") {
          yield* settleToolCall(toolCallID)
          return false
        }
        yield* session.updatePart({
          ...match.part,
          state: {
            status: "error",
            input: match.part.state.input,
            error: errorMessage(error),
            metadata: match.part.state.metadata,
            time: { start: match.part.state.time.start, end: Date.now() },
          },
        })
        if (
          error instanceof Permission.RejectedError ||
          error instanceof Question.RejectedError ||
          error instanceof Suggestion.DismissedError
        ) {
          ctx.blocked = ctx.shouldBreak
        }
        yield* settleToolCall(toolCallID)
        return true
      })

      const handleEvent = Effect.fnUntraced(function* (value: StreamEvent) {
        yield* activity.touch(ctx.sessionID) // nocowboy_change
        switch (value.type) {
          case "start":
            yield* status.set(ctx.sessionID, { type: "busy" })
            return

          case "reasoning-start":
            if (value.id in ctx.reasoningMap) return
            ctx.step.reasoning = true
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Reasoning.Started, {
                sessionID: ctx.sessionID,
                reasoningID: value.id,
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            ctx.reasoningMap[value.id] = {
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "reasoning",
              text: "",
              time: { start: Date.now() },
              metadata: value.providerMetadata,
            }
            yield* session.updatePart(ctx.reasoningMap[value.id])
            return

          case "reasoning-delta":
            if (!(value.id in ctx.reasoningMap)) return
            ctx.reasoningMap[value.id].text += value.text
            if (value.providerMetadata) ctx.reasoningMap[value.id].metadata = value.providerMetadata
            yield* session.updatePartDelta({
              sessionID: ctx.reasoningMap[value.id].sessionID,
              messageID: ctx.reasoningMap[value.id].messageID,
              partID: ctx.reasoningMap[value.id].id,
              field: "text",
              delta: value.text,
            })
            return

          case "reasoning-end":
            if (!(value.id in ctx.reasoningMap)) return
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Reasoning.Ended, {
                sessionID: ctx.sessionID,
                reasoningID: value.id,
                text: ctx.reasoningMap[value.id].text,
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            // oxlint-disable-next-line no-self-assign -- reactivity trigger
            ctx.reasoningMap[value.id].text = ctx.reasoningMap[value.id].text
            ctx.reasoningMap[value.id].time = { ...ctx.reasoningMap[value.id].time, end: Date.now() }
            if (value.providerMetadata) ctx.reasoningMap[value.id].metadata = value.providerMetadata
            yield* session.updatePart(ctx.reasoningMap[value.id])
            delete ctx.reasoningMap[value.id]
            return

          case "tool-input-start":
            if (ctx.assistantMessage.summary) {
              throw new Error(`Tool call not allowed while generating summary: ${value.toolName}`)
            }
            ctx.step.tool = true
            ctx.dev.starts += 1
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Tool.Input.Started, {
                sessionID: ctx.sessionID,
                callID: value.id,
                name: value.toolName,
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            const part = yield* session.updatePart({
              id: ctx.toolcalls[value.id]?.partID ?? PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "tool",
              tool: value.toolName,
              callID: value.id,
              state: { status: "pending", input: {}, raw: "" },
              metadata: value.providerExecuted ? { providerExecuted: true } : undefined,
            } satisfies MessageV2.ToolPart)
            ctx.toolcalls[value.id] = {
              done: yield* Deferred.make<void>(),
              partID: part.id,
              messageID: part.messageID,
              sessionID: part.sessionID,
            }
            return

          case "tool-input-delta":
            return

          case "tool-input-end": {
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Tool.Input.Ended, {
                sessionID: ctx.sessionID,
                callID: value.id,
                text: "",
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            return
          }

          case "tool-call": {
            if (ctx.assistantMessage.summary) {
              throw new Error(`Tool call not allowed while generating summary: ${value.toolName}`)
            }
            ctx.step.tool = true
            ctx.dev.calls[value.toolCallId] = {
              tool: value.toolName,
              invalid: value.invalid === true,
            }
            if (value.invalid !== true) ctx.validCalls += 1
            if (value.invalid === true) {
              ctx.dev.parseErrors.push({
                callID: value.toolCallId,
                tool: value.toolName,
                error: errorMessage(value.error ?? "invalid tool input"),
              })
            }
            if (!ctx.toolcalls[value.toolCallId]) {
              log.warn("tool-call without prior tool-input-start", {
                toolCallId: value.toolCallId,
                toolName: value.toolName,
              })
              const part = yield* session.updatePart({
                id: PartID.ascending(),
                messageID: ctx.assistantMessage.id,
                sessionID: ctx.assistantMessage.sessionID,
                type: "tool",
                tool: value.toolName,
                callID: value.toolCallId,
                state: { status: "pending", input: {}, raw: "" },
              } satisfies MessageV2.ToolPart)
              ctx.toolcalls[value.toolCallId] = {
                done: yield* Deferred.make<void>(),
                partID: part.id,
                messageID: part.messageID,
                sessionID: part.sessionID,
              }
            }
            const toolCall = yield* readToolCall(value.toolCallId)
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Tool.Called, {
                sessionID: ctx.sessionID,
                callID: value.toolCallId,
                tool: value.toolName,
                input: value.input,
                provider: {
                  executed: toolCall?.part.metadata?.providerExecuted === true,
                  ...(value.providerMetadata ? { metadata: value.providerMetadata } : {}),
                },
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            yield* updateToolCall(value.toolCallId, (match) => ({
              ...match,
              tool: value.toolName,
              state: {
                ...match.state,
                status: "running",
                input: value.input,
                time: { start: Date.now() },
              },
              metadata: match.metadata?.providerExecuted
                ? { ...value.providerMetadata, providerExecuted: true }
                : value.providerMetadata,
            }))

            const parts = MessageV2.parts(ctx.assistantMessage.id)
            const recentParts = parts.slice(-DOOM_LOOP_THRESHOLD)

            if (
              recentParts.length !== DOOM_LOOP_THRESHOLD ||
              !recentParts.every(
                (part) =>
                  part.type === "tool" &&
                  part.tool === value.toolName &&
                  part.state.status !== "pending" &&
                  JSON.stringify(part.state.input) === JSON.stringify(value.input),
              )
            ) {
              return
            }

            const agent = yield* agents.get(ctx.assistantMessage.agent)
            yield* permission.ask({
              permission: "doom_loop",
              patterns: [value.toolName],
              sessionID: ctx.assistantMessage.sessionID,
              metadata: { tool: value.toolName, input: value.input },
              always: [value.toolName],
              ruleset: agent.permission,
            })
            return
          }

          case "tool-result": {
            ctx.dev.results += 1
            const toolCall = yield* readToolCall(value.toolCallId)
            const toolAttachments: MessageV2.FilePart[] = (
              Array.isArray(value.output.attachments) ? value.output.attachments : []
            ).filter(
              (attachment: unknown): attachment is MessageV2.FilePart =>
                isRecord(attachment) &&
                attachment.type === "file" &&
                typeof attachment.mime === "string" &&
                typeof attachment.url === "string",
            )
            const normalized = yield* Effect.forEach(toolAttachments, (attachment) =>
              attachment.mime.startsWith("image/")
                ? image.normalize(attachment).pipe(
                    Effect.catchIf(
                      (error) => error instanceof Image.ResizerUnavailableError,
                      () => Effect.succeed(attachment),
                    ),
                    Effect.exit,
                  )
                : Effect.succeed(Exit.succeed<MessageV2.FilePart>(attachment)),
            )
            const omitted = normalized.filter(Exit.isFailure).length
            const attachments = normalized.filter(Exit.isSuccess).map((item) => item.value)
            const output = {
              ...value.output,
              output:
                omitted === 0
                  ? value.output.output
                  : `${value.output.output}\n\n[${omitted} image${omitted === 1 ? "" : "s"} omitted: could not be resized below the image size limit.]`,
              attachments: attachments?.length ? attachments : undefined,
            }
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Tool.Success, {
                sessionID: ctx.sessionID,
                callID: value.toolCallId,
                structured: output.metadata,
                content: [
                  {
                    type: "text",
                    text: output.output,
                  },
                  ...(output.attachments?.map((item: MessageV2.FilePart) => ({
                    type: "file",
                    uri: item.url,
                    mime: item.mime,
                    name: item.filename,
                  })) ?? []),
                ],
                provider: {
                  executed: toolCall?.part.metadata?.providerExecuted === true,
                },
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            yield* completeToolCall(value.toolCallId, output)
            if (value.output.metadata?.dismissed === true) {
              ctx.blocked = ctx.shouldBreak
            }
            return
          }

          case "tool-error": {
            const devCall = ctx.dev.calls[value.toolCallId]
            if (devCall?.invalid) {
              const existing = ctx.dev.parseErrors.find((item) => item.callID === value.toolCallId)
              const message = errorMessage(value.error)
              if (existing) existing.error = message
              else
                ctx.dev.parseErrors.push({
                  callID: value.toolCallId,
                  tool: value.toolName,
                  error: message,
                })
            } else {
              ctx.dev.failed.add(value.toolCallId)
            }
            const toolCall = yield* readToolCall(value.toolCallId)
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Tool.Failed, {
                sessionID: ctx.sessionID,
                callID: value.toolCallId,
                error: {
                  type: "unknown",
                  message: errorMessage(value.error),
                },
                provider: {
                  executed: toolCall?.part.metadata?.providerExecuted === true,
                },
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            yield* failToolCall(value.toolCallId, value.error)
            return
          }

          case "tool-output-denied":
            ctx.dev.denied += 1
            return

          case "error": {
            // A content-embedded call the normalizer could not parse is not a
            // transport failure: record the reason and let the step finish so
            // the self-correct handler re-prompts instead of halting.
            const malformed = malformedToolCallData(value.error)
            if (malformed) {
              ctx.malformed = malformed
              ctx.explicitMalformed = true
              slog.warn("malformed tool call recovered from content", malformed)
              return
            }
            throw value.error
          }

          case "start-step":
            ctx.stepStart = performance.now()
            ctx.step = { reasoning: false, text: false, tool: false }
            ctx.dev = newDevTurnTrack()
            if (!ctx.snapshot)
              ctx.snapshot = yield* snapshot.track({
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.id,
                snapshotInitialization: input.snapshotInitialization,
              })
            if (!ctx.assistantMessage.summary) {
              // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
              if (flags.experimentalEventSystem) {
                yield* events.publish(SessionEvent.Step.Started, {
                  sessionID: ctx.sessionID,
                  agent: input.assistantMessage.agent,
                  model: {
                    id: ModelV2.ID.make(ctx.model.id),
                    providerID: ProviderV2.ID.make(ctx.model.providerID),
                    variant: ModelV2.VariantID.make(input.assistantMessage.variant ?? "default"),
                  },
                  snapshot: ctx.snapshot,
                  timestamp: DateTime.makeUnsafe(Date.now()),
                })
              }
            }
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.sessionID,
              snapshot: ctx.snapshot,
              type: "step-start",
            })
            return

          case "finish-step": {
            const completedSnapshot = yield* snapshot.track({
              sessionID: ctx.sessionID,
              messageID: ctx.assistantMessage.id,
              snapshotInitialization: input.snapshotInitialization,
            })
            const usage = Session.getUsage({
              model: ctx.model,
              usage: value.usage,
              metadata: value.providerMetadata,
            })
            // ctx.stepStart is 0 until `start-step` fires, which would feed a
            // huge bogus `elapsed` into telemetry. Fall back to now().
            NoCowboySessionProcessor.trackStep({
              sessionID: ctx.sessionID,
              model: ctx.model,
              tokens: usage.tokens,
              cost: usage.cost,
              elapsed: Math.round(performance.now() - (ctx.stepStart || performance.now())),
              telemetry: ctx.telemetry,
            })
            const signals = devTurnSignals(ctx.dev)
            // Malformed classification is not gated by developer mode: a
            // malformed call must be recovered or logged on every turn.
            if (ctx.validCalls === 0) {
              const detected = classifyMalformedToolCall({
                finish: value.finishReason,
                signals,
                hasValidCall: false,
              })
              if (detected) ctx.malformed ??= detected
            }
            // Developer mode: classify this step from the tool-call evidence
            // observed in the stream. No I/O unless the flag is on.
            if (flags.devMode) {
              const cfg = yield* config.get()
              const parseErrors = ctx.dev.parseErrors.map((item) =>
                item.tool ? { tool: item.tool, error: item.error } : { error: item.error },
              )
              if (signals.starts > signals.calls) {
                parseErrors.push({ error: "tool input stream ended without a parseable tool call" })
              }
              const instance = yield* InstanceRef
              yield* Effect.sync(() =>
                recordDevTurn({
                  enabled: true,
                  sessionID: ctx.sessionID,
                  providerID: ctx.model.providerID,
                  modelID: ctx.model.id,
                  outcome: classifyDevTurn(signals),
                  signals,
                  parseErrors,
                  configPath: cfg.dev_mode?.path,
                  projectDir: instance?.directory,
                }),
              )
            }
            if (!ctx.assistantMessage.summary) {
              // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
              if (flags.experimentalEventSystem) {
                yield* events.publish(SessionEvent.Step.Ended, {
                  sessionID: ctx.sessionID,
                  finish: value.finishReason,
                  cost: usage.cost,
                  tokens: usage.tokens,
                  snapshot: completedSnapshot,
                  timestamp: DateTime.makeUnsafe(Date.now()),
                })
              }
            }
            ctx.assistantMessage.finish = value.finishReason
            yield* reconcile()
            ctx.assistantMessage.cost += usage.cost
            ctx.assistantMessage.tokens = usage.tokens
            yield* session.updatePart({
              id: PartID.ascending(),
              reason: value.finishReason,
              snapshot: completedSnapshot,
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "step-finish",
              tokens: usage.tokens,
              cost: usage.cost,
            })
            const warn = NoCowboySessionProcessor.lengthWarning({ msg: ctx.assistantMessage, step: ctx.step })
            if (warn) {
              yield* session.updatePart({
                id: PartID.ascending(),
                messageID: ctx.assistantMessage.id,
                sessionID: ctx.assistantMessage.sessionID,
                type: "text",
                text: warn,
                ignored: true,
              })
            }
            const providerError = NoCowboySessionProcessor.providerFinishError(ctx.assistantMessage)
            if (providerError) {
              yield* bus.publish(Session.Event.Error, {
                sessionID: ctx.assistantMessage.sessionID,
                error: providerError,
              })
              yield* status.set(ctx.sessionID, { type: "idle" })
            }
            yield* session.updateMessage(ctx.assistantMessage)
            if (ctx.snapshot) {
              const patch = yield* snapshot.patch(ctx.snapshot)
              if (patch.files.length) {
                yield* session.updatePart({
                  id: PartID.ascending(),
                  messageID: ctx.assistantMessage.id,
                  sessionID: ctx.sessionID,
                  type: "patch",
                  hash: patch.hash,
                  files: patch.files,
                })
              }
              ctx.snapshot = undefined
            }
            yield* summary
              .summarize({
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.parentID,
              })
              .pipe(Effect.ignore, Effect.forkIn(scope))
            if (
              !ctx.assistantMessage.summary &&
              isOverflow({
                cfg: yield* config.get(),
                tokens: usage.tokens,
                model: ctx.model,
                outputTokenMax: flags.outputTokenMax,
              })
            ) {
              ctx.needsCompaction = true
              ctx.compactionError = new MessageV2.ContextOverflowError({
                message: "Input exceeds context window of this model",
              }).toObject()
            }
            return
          }

          case "text-start":
            if (!ctx.assistantMessage.summary) {
              // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
              if (flags.experimentalEventSystem) {
                yield* events.publish(SessionEvent.Text.Started, {
                  sessionID: ctx.sessionID,
                  timestamp: DateTime.makeUnsafe(Date.now()),
                })
              }
            }
            ctx.currentText = {
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "text",
              text: "",
              time: { start: Date.now() },
              metadata: value.providerMetadata,
            }
            yield* session.updatePart(ctx.currentText)
            return

          case "text-delta":
            if (!ctx.currentText) return
            ctx.currentText.text += value.text
            if (value.text.trim()) ctx.step.text = true
            if (value.providerMetadata) ctx.currentText.metadata = value.providerMetadata
            yield* session.updatePartDelta({
              sessionID: ctx.currentText.sessionID,
              messageID: ctx.currentText.messageID,
              partID: ctx.currentText.id,
              field: "text",
              delta: value.text,
            })
            return

          case "text-end":
            if (!ctx.currentText) return
            // oxlint-disable-next-line no-self-assign -- reactivity trigger
            ctx.currentText.text = ctx.currentText.text
            ctx.currentText.text = (yield* plugin.trigger(
              "experimental.text.complete",
              {
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.id,
                partID: ctx.currentText.id,
              },
              { text: ctx.currentText.text },
            )).text
            if (ctx.currentText.text.trim()) ctx.step.text = true
            if (!ctx.assistantMessage.summary) {
              // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
              if (flags.experimentalEventSystem) {
                yield* events.publish(SessionEvent.Text.Ended, {
                  sessionID: ctx.sessionID,
                  text: ctx.currentText.text,
                  timestamp: DateTime.makeUnsafe(Date.now()),
                })
              }
            }
            {
              const end = Date.now()
              ctx.currentText.time = { start: ctx.currentText.time?.start ?? end, end }
            }
            if (value.providerMetadata) ctx.currentText.metadata = value.providerMetadata
            yield* session.updatePart(ctx.currentText)
            ctx.currentText = undefined
            return

          case "finish":
            return

          default:
            slog.info("unhandled", { event: value.type, value })
            return
        }
      })

      const cleanup = Effect.fn("SessionProcessor.cleanup")(function* () {
        if (ctx.snapshot) {
          const patch = yield* snapshot.patch(ctx.snapshot)
          if (patch.files.length) {
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.sessionID,
              type: "patch",
              hash: patch.hash,
              files: patch.files,
            })
          }
          ctx.snapshot = undefined
        }

        if (ctx.currentText) {
          const end = Date.now()
          ctx.currentText.time = { start: ctx.currentText.time?.start ?? end, end }
          yield* session.updatePart(ctx.currentText)
          ctx.currentText = undefined
        }

        for (const part of Object.values(ctx.reasoningMap)) {
          const end = Date.now()
          yield* session.updatePart({
            ...part,
            time: { start: part.time.start ?? end, end },
          })
        }
        ctx.reasoningMap = {}

        // A tool that is still registered is in flight, not orphaned: wait for
        // its own completion so the truncated output is persisted. The outer
        // cancel budget (3 s) is the bound for a tool that ignores the abort,
        // so this wait cannot pin the turn forever.
        const liveTools = ToolCancellation.count(ctx.sessionID) > 0
        yield* Effect.forEach(
          Object.values(ctx.toolcalls),
          (call) =>
            liveTools
              ? Deferred.await(call.done).pipe(Effect.timeout("2 seconds"), Effect.ignore)
              : Deferred.await(call.done).pipe(Effect.timeout("250 millis"), Effect.ignore),
          { concurrency: "unbounded" },
        )

        for (const toolCallID of Object.keys(ctx.toolcalls)) {
          const match = yield* readToolCall(toolCallID)
          if (!match) continue
          const part = match.part
          // Only an in-flight call is finalized here. A typed `timed_out` or an
          // already completed/failed call is authoritative.
          if (part.state.status !== "running" && part.state.status !== "pending") {
            delete ctx.toolcalls[toolCallID]
            continue
          }
          // Still registered after the wait: the tool owns the final state.
          if (ToolCancellation.count(ctx.sessionID) > 0) continue
          const end = Date.now()
          const metadata = "metadata" in part.state && isRecord(part.state.metadata) ? part.state.metadata : {}
          yield* session.updatePart({
            ...part,
            state: {
              ...part.state,
              status: "error",
              error: "Tool execution aborted",
              metadata: { ...metadata, interrupted: true },
              time: { start: "time" in part.state ? part.state.time.start : end, end },
            },
          })
        }
        ctx.toolcalls = {}
        NoCowboySessionProcessor.guardEmptyToolCalls(ctx.assistantMessage, MessageV2.parts(ctx.assistantMessage.id))
        ctx.assistantMessage.time.completed = Date.now()
        yield* reconcile()
        yield* session.updateMessage(ctx.assistantMessage)
      })

      const halt = Effect.fn("SessionProcessor.halt")(function* (e: unknown) {
        if (e instanceof NoCowboySessionOverflow.PreflightError) {
          ctx.needsCompaction = true
          return
        }
        slog.error("process", { error: errorMessage(e), stack: e instanceof Error ? e.stack : undefined })
        const error = parse(e)
        ctx.compactionError = MessageV2.ContextOverflowError.isInstance(error) ? error : ctx.compactionError
        if (MessageV2.ContextOverflowError.isInstance(error)) {
          ctx.needsCompaction = true
          yield* bus.publish(Session.Event.Error, { sessionID: ctx.sessionID, error })
          return
        }
        if (!ctx.assistantMessage.summary) {
          // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
          if (flags.experimentalEventSystem) {
            yield* events.publish(SessionEvent.Step.Failed, {
              sessionID: ctx.sessionID,
              error: {
                type: "unknown",
                message: errorMessage(e),
              },
              timestamp: DateTime.makeUnsafe(Date.now()),
            })
          }
        }
        ctx.assistantMessage.error = error
        yield* bus.publish(Session.Event.Error, {
          sessionID: ctx.assistantMessage.sessionID,
          error: ctx.assistantMessage.error,
        })
        yield* status.set(ctx.sessionID, { type: "idle" })
      })

      const recoverMalformed = Effect.fn("SessionProcessor.recoverMalformed")(function* (
        malformed: MalformedToolCall,
        streamInput: LLM.StreamInput,
      ) {
        const budget = nextCorrection(ctx.sessionID)
        const retry = SessionRetry.malformedToolCall({
          malformed,
          attempt: budget.attempt,
          max: budget.max,
          provider: ctx.model.providerID,
        })
        if (!budget.allowed) {
          // Never a silent drop: the failure is logged with its reason and the
          // turn is closed with a retryable error the user can act on.
          slog.error("malformed tool call: correction budget exhausted", {
            reason: retry.message,
            malformed,
          })
          ctx.assistantMessage.error = new MessageV2.APIError({
            message: `${retry.message}: ${malformed.detail}`,
            isRetryable: true,
          }).toObject()
          yield* bus.publish(Session.Event.Error, {
            sessionID: ctx.sessionID,
            error: ctx.assistantMessage.error,
          })
          yield* status.set(ctx.sessionID, { type: "idle" })
          ctx.selfCorrect = "stop"
          return
        }

        slog.warn("malformed tool call: re-prompting", {
          reason: retry.message,
          malformed,
        })
        const correction = buildCorrection({
          sessionID: ctx.sessionID,
          malformed,
          attempt: budget.attempt,
          max: budget.max,
          previous: {
            agent: streamInput.user.agent,
            model: streamInput.user.model,
            tools: streamInput.user.tools,
          },
        })
        yield* session.updateMessage(correction.info)
        yield* session.updatePart(correction.part)
        NoCowboySessionPromptQueue.retarget(ctx.sessionID, correction.info.id)
        yield* status.set(ctx.sessionID, {
          type: "retry",
          attempt: budget.attempt,
          message: retry.message,
          action: retry.action,
          next: Date.now(),
        })
        ctx.selfCorrect = "continue"
      })

      const output = {
        compactError: () => ctx.compactionError,
      }

      const process = Effect.fn("SessionProcessor.process")(function* (streamInput: LLM.StreamInput) {
        slog.info("process")
        ctx.needsCompaction = false
        ctx.compactionError = undefined
        ctx.shouldBreak = (yield* config.get()).experimental?.continue_loop_on_deny !== true

        return yield* Effect.gen(function* () {
          yield* Effect.gen(function* () {
            ctx.currentText = undefined
            ctx.reasoningMap = {}
            ctx.step = { reasoning: false, text: false, tool: false }

            // nocowboy_change — surface provider stalls in the UI. The idle
            // watchdog fires these from a raw JS timer, so status.set is
            // bridged back into the Effect runtime. onStall attaches a
            // countdown to the busy status; onStallClear removes it once the
            // stream resumes. Without this a stall looked like a frozen
            // spinner and the watchdog abort felt random.
            const bridge = yield* EffectBridge.make()
            const onStall = (info: StallInfo) =>
              bridge.fork(
                status.set(ctx.sessionID, {
                  type: "busy",
                  stall: {
                    phase: info.phase,
                    message: info.message,
                    stalled_at: info.stalledAt,
                    budget_ms: info.budgetMs,
                  },
                }),
              )
            const onStallClear = () => bridge.fork(status.set(ctx.sessionID, { type: "busy" }))

            const stream = llm.stream({
              ...streamInput,
              preflight: !ctx.assistantMessage.summary,
              onStall,
              onStallClear,
              // nocowboy_change - do not let the idle watchdog abort while a tool is in flight
              // (e.g. `question` waiting for the user); the wait is ours, not the provider's.
              toolBusy: () => ToolBusy.isBusy(ctx.sessionID),
            })

            // The stream idle timeout lives at the provider layer
            // (`src/nocowboy/session/stream-idle.ts`, applied in session/llm.ts)
            // so it observes the raw SSE async-iterable instead of wrapping the
            // Effect stream, which is incompatible with `Stream.timeoutOrElse`.
            yield* stream.pipe(
              Stream.tap((event) => handleEvent(event)),
              Stream.takeUntil(() => ctx.needsCompaction),
              Stream.runDrain,
            )
          }).pipe(
            Effect.onInterrupt(() =>
              Effect.gen(function* () {
                aborted = true
                ac.abort()
                if (!ctx.assistantMessage.error) {
                  yield* halt(new DOMException("Aborted", "AbortError"))
                }
              }),
            ),
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => Effect.fail(Cause.squash(cause)),
            ),
            Effect.retry(
              SessionRetry.policy({
                provider: input.model.providerID,
                parse,
                ...NoCowboySessionProcessor.retryOpts({ sessionID: ctx.sessionID, abort: ac.signal, set: status.set }),
                set: (info) => {
                  // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
                  const event = flags.experimentalEventSystem
                    ? events.publish(SessionEvent.Retried, {
                        sessionID: ctx.sessionID,
                        attempt: info.attempt,
                        error: {
                          message: info.message,
                          isRetryable: true,
                        },
                        timestamp: DateTime.makeUnsafe(Date.now()),
                      })
                    : Effect.void
                  return event.pipe(
                    Effect.andThen(
                      status.set(ctx.sessionID, {
                        type: "retry",
                        attempt: info.attempt,
                        message: info.message,
                        action: info.action,
                        next: info.next,
                      }),
                    ),
                  )
                },
              }),
            ),
            Effect.catch(halt),
            Effect.ensuring(cleanup()),
          )

          if (ctx.needsCompaction) return "compact"

          // Self-correct: a malformed tool call either becomes a corrective
          // re-prompt (bounded) or fails with an explicit, logged reason.
          if (!ctx.assistantMessage.summary && !ctx.assistantMessage.error && !ctx.blocked) {
            const malformed = ctx.explicitMalformed
              ? ctx.malformed
              : ctx.validCalls === 0
                ? ctx.malformed
                : undefined
            if (malformed) {
              yield* recoverMalformed(malformed, streamInput)
              if (ctx.selfCorrect) return ctx.selfCorrect
            } else {
              resetCorrections(ctx.sessionID)
            }
          }

          if (ctx.blocked || ctx.assistantMessage.error) return "stop"
          return "continue"
        })
      })

      return {
        get message() {
          return ctx.assistantMessage
        },
        updateToolCall,
        completeToolCall,
        ...output,
        process,
      } satisfies Handle
    })

    return Service.of({ create })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(Session.defaultLayer),
    Layer.provide(Snapshot.defaultLayer),
    Layer.provide(Agent.defaultLayer),
    Layer.provide(LLM.defaultLayer),
    Layer.provide(Permission.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(SessionSummary.defaultLayer),
    Layer.provide(SessionStatus.defaultLayer),
    Layer.provide(Activity.defaultLayer), // nocowboy_change
    Layer.provide(Image.defaultLayer),
    Layer.provide(Bus.layer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(RuntimeFlags.defaultLayer),
    Layer.provide(EventV2Bridge.defaultLayer),
  ),
)

export * as SessionProcessor from "./processor"
