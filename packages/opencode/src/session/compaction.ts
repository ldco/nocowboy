import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import * as Session from "./session"
import { SessionID, MessageID, PartID } from "./schema"
import { Provider } from "@/provider/provider"
import { MessageV2 } from "./message-v2"
import { Token } from "@/util/token"
import * as Log from "@nocowboy/core/util/log"
import { SessionProcessor } from "./processor"
import { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import { Config } from "@/config/config"
import { NotFoundError } from "@/storage/storage"
import { ModelID, ProviderID } from "@/provider/schema"
import { Effect, Layer, Context, Deferred, Schema } from "effect"
import * as DateTime from "effect/DateTime"
import { InstanceState } from "@/effect/instance-state"
import { isOverflow as overflow, usable } from "./overflow"
import { serviceUse } from "@/effect/service-use"
import { NoCowboySessionPromptQueue } from "@/nocowboy/session/prompt-queue"
import { KiloCompactionPayloadRecovery } from "@/nocowboy/session/compaction-payload-recovery"
import { KiloCompactionChunks } from "@/nocowboy/session/compaction-chunks"
import { SessionExport } from "@/nocowboy/session-export"
import { NoCowboySession } from "@/nocowboy/session"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionEvent } from "@nocowboy/core/session-event"
import { Activity } from "@/nocowboy/session/activity"
import { IdleCompaction } from "@/nocowboy/session/idle-compaction"
import { initialPruneScan, scanPrunePage } from "./prune-plan"
import { projectHead } from "./compaction-head"

const log = Log.create({ service: "session.compaction" })

export const Event = {
  Compacted: BusEvent.define(
    "session.compacted",
    Schema.Struct({
      sessionID: SessionID,
    }),
  ),
}

export const PRUNE_MINIMUM = 20_000
export const PRUNE_PROTECT = 40_000
const TOOL_OUTPUT_MAX_CHARS = 2_000
const PRUNE_PROTECTED_TOOLS = ["skill"]
const DEFAULT_TAIL_TURNS = 2
const MIN_PRESERVE_RECENT_TOKENS = 2_000
const MAX_PRESERVE_RECENT_TOKENS = 8_000
const SUMMARY_TEMPLATE = `Output exactly the Markdown structure shown inside <template> and keep the section order unchanged. Do not include the <template> tags in your response.
<template>
## Goal
- [single-sentence task summary]

## Constraints & Preferences
- [user constraints, preferences, specs, or "(none)"]

## Progress
### Done
- [completed work or "(none)"]

### In Progress
- [current work or "(none)"]

### Blocked
- [blockers or "(none)"]

## Key Decisions
- [decision and why, or "(none)"]

## Next Steps
- [ordered next actions or "(none)"]

## Critical Context
- [important technical facts, errors, open questions, or "(none)"]

## Relevant Files
- [file or directory path: why it matters, or "(none)"]
</template>

Rules:
- Keep every section, even when empty.
- Use terse bullets, not prose paragraphs.
- Preserve exact file paths, commands, error strings, and identifiers when known.
- Do not mention the summary process or that context was compacted.`
type Turn = {
  start: number
  end: number
  id: MessageID
}

type Tail = {
  start: number
  id: MessageID
}

type CompletedCompaction = {
  userIndex: number
  assistantIndex: number
  summary: string | undefined
}

export type PruneReason = "normal" | "post-compaction" | "payload-limit"

function summaryText(message: MessageV2.WithParts) {
  const text = message.parts
    .filter((part): part is MessageV2.TextPart => part.type === "text")
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim()
  return text || undefined
}

function completedCompactions(messages: MessageV2.WithParts[]) {
  const users = new Map<MessageID, number>()
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (msg.info.role !== "user") continue
    if (!msg.parts.some((part) => part.type === "compaction")) continue
    users.set(msg.info.id, i)
  }

  return messages.flatMap((msg, assistantIndex): CompletedCompaction[] => {
    if (msg.info.role !== "assistant") return []
    if (!msg.info.summary || !msg.info.finish || msg.info.error) return []
    const userIndex = users.get(msg.info.parentID)
    if (userIndex === undefined) return []
    return [{ userIndex, assistantIndex, summary: summaryText(msg) }]
  })
}

function buildPrompt(input: { previousSummary?: string; context: string[] }) {
  const anchor = input.previousSummary
    ? [
        "Update the anchored summary below using the conversation history above.",
        "Preserve still-true details, remove stale details, and merge in the new facts.",
        "<previous-summary>",
        input.previousSummary,
        "</previous-summary>",
      ].join("\n")
    : "Create a new anchored summary from the conversation history above."
  return [anchor, SUMMARY_TEMPLATE, ...input.context].join("\n\n")
}

function preserveRecentBudget(input: { cfg: Config.Info; model: Provider.Model; outputTokenMax?: number }) {
  return (
    input.cfg.compaction?.preserve_recent_tokens ??
    Math.min(MAX_PRESERVE_RECENT_TOKENS, Math.max(MIN_PRESERVE_RECENT_TOKENS, Math.floor(usable(input) * 0.25)))
  )
}

function turns(messages: MessageV2.WithParts[]) {
  const result: Turn[] = []
  let prev: Turn | undefined
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (msg.info.role !== "user") continue
    // Every user row is a boundary, including a compaction marker. The
    // summary assistant row that follows a marker must not be glued to the
    // previous turn: its (potentially huge) size would consume the tail
    // budget and push a real turn out of the retained tail.
    if (prev) prev.end = i
    if (msg.parts.some((part) => part.type === "compaction")) {
      prev = undefined
      continue
    }
    prev = { start: i, end: messages.length, id: msg.info.id }
    result.push(prev)
  }
  return result
}

function splitTurn(input: {
  messages: MessageV2.WithParts[]
  turn: Turn
  model: Provider.Model
  budget: number
  estimate: (input: { messages: MessageV2.WithParts[]; model: Provider.Model }) => Effect.Effect<number>
}) {
  return Effect.gen(function* () {
    if (input.budget <= 0) return undefined
    if (input.turn.end - input.turn.start <= 1) return undefined
    for (let start = input.turn.start + 1; start < input.turn.end; start++) {
      const size = yield* input.estimate({
        messages: input.messages.slice(start, input.turn.end),
        model: input.model,
      })
      if (size > input.budget) continue
      return {
        start,
        id: input.messages[start]!.info.id,
      } satisfies Tail
    }
    return undefined
  })
}

export interface Interface {
  readonly isOverflow: (input: {
    tokens: MessageV2.Assistant["tokens"]
    model: Provider.Model
  }) => Effect.Effect<boolean>
  readonly prune: (input: { sessionID: SessionID; reason?: PruneReason }) => Effect.Effect<void>
  readonly process: (input: {
    parentID: MessageID
    messages: MessageV2.WithParts[]
    sessionID: SessionID
    auto: boolean
    overflow?: boolean
  }) => Effect.Effect<"continue" | "stop">
  readonly create: (input: {
    sessionID: SessionID
    agent: string
    model: { providerID: ProviderID; modelID: ModelID }
    auto: boolean
    overflow?: boolean
  }) => Effect.Effect<void>
  /**
   * Compact one idle session if it is over its idle threshold and still above
   * the compaction window. `now` is injectable so tests drive idle time
   * deterministically instead of sleeping for minutes.
   */
  readonly idle: (input: {
    sessionID: SessionID
    now?: number
    /** Explicit parent window (tests); production resolves it from the parent session. */
    parentWindow?: number
    /**
     * Longest this caller is willing to wait for idle, in milliseconds.
     *
     * The idle watcher shortens the window under memory pressure, and it waits
     * exactly that long before asking. The decision must use the same number:
     * with the configured window here, the watcher woke at 30 s, the decision
     * said `not-idle` (still short of 300 s), and the loop asked again
     * immediately — a busy loop logging thousands of ticks per hour
     * (measured 2026-11-11). Clamped to the configured window; a caller can
     * only narrow it.
     */
    idleMs?: number
  }) => Effect.Effect<IdleCompaction.Result>
  readonly idleInFlight: (sessionID: SessionID) => Effect.Effect<boolean>
  readonly awaitIdle: (sessionID: SessionID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@nocowboy/SessionCompaction") {}

export const use = serviceUse(Service)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const config = yield* Config.Service
    const session = yield* Session.Service
    const agents = yield* Agent.Service
    const plugin = yield* Plugin.Service
    const processors = yield* SessionProcessor.Service
    const provider = yield* Provider.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const activity = yield* Activity.Service
    const idleRuns = new Map<SessionID, Deferred.Deferred<void>>()

    const isOverflow = Effect.fn("SessionCompaction.isOverflow")(function* (input: {
      tokens: MessageV2.Assistant["tokens"]
      model: Provider.Model
    }) {
      return overflow({
        cfg: yield* config.get(),
        tokens: input.tokens,
        model: input.model,
        outputTokenMax: flags.outputTokenMax,
      })
    })

    const estimate = Effect.fn("SessionCompaction.estimate")(function* (input: {
      messages: MessageV2.WithParts[]
      model: Provider.Model
    }) {
      const msgs = yield* MessageV2.toModelMessagesEffect(input.messages, input.model)
      return Token.estimate(JSON.stringify(msgs))
    })

    const select = Effect.fn("SessionCompaction.select")(function* (input: {
      messages: MessageV2.WithParts[]
      cfg: Config.Info
      model: Provider.Model
    }) {
      const limit = input.cfg.compaction?.tail_turns ?? DEFAULT_TAIL_TURNS
      if (limit <= 0) return { head: input.messages, tail_start_id: undefined }
      const budget = preserveRecentBudget({
        cfg: input.cfg,
        model: input.model,
        outputTokenMax: flags.outputTokenMax,
      })
      const all = turns(input.messages)
      if (!all.length) return { head: input.messages, tail_start_id: undefined }
      const recent = all.slice(-limit)
      const sizes = yield* Effect.forEach(
        recent,
        (turn) =>
          estimate({
            messages: input.messages.slice(turn.start, turn.end),
            model: input.model,
          }),
        { concurrency: 1 },
      )

      let total = 0
      let keep: Tail | undefined
      for (let i = recent.length - 1; i >= 0; i--) {
        const turn = recent[i]!
        const size = sizes[i]
        if (total + size <= budget) {
          total += size
          keep = { start: turn.start, id: turn.id }
          continue
        }
        const remaining = budget - total
        const split = yield* splitTurn({
          messages: input.messages,
          turn,
          model: input.model,
          budget: remaining,
          estimate,
        })
        if (split) keep = split
        else if (!keep) log.info("tail fallback", { budget, size, total })
        break
      }

      if (!keep || keep.start === 0) return { head: input.messages, tail_start_id: undefined }
      return {
        head: input.messages.slice(0, keep.start),
        tail_start_id: keep.id,
      }
    })

    // goes backwards through parts until there are PRUNE_PROTECT tokens worth of tool
    // calls, then erases output of older tool calls to free context space
    const prune = Effect.fn("SessionCompaction.prune")(function* (input: {
      sessionID: SessionID
      reason?: PruneReason
    }) {
      const cfg = yield* config.get()
      const reason = input.reason ?? "normal"
      if (cfg.compaction?.prune === false) return
      if (reason === "normal" && cfg.compaction?.prune !== true) return
      log.info("pruning", { reason })

      // Read the history backwards one page at a time. `session.messages()`
      // materialises every message and part of the session into one array on
      // every turn, which on a long session is the allocation that pushes the
      // process into the harness scope's soft limit. The pure scan keeps the
      // old semantics (two protected turns, protect window, summary and
      // compacted boundaries) and adds a per-call work budget so one turn
      // cannot walk an unbounded history.
      const PRUNE_PAGE = 20
      const targets: MessageV2.ToolPart[] = []
      let scan = initialPruneScan()
      let before: string | undefined
      while (!scan.done && !scan.budget) {
        const page = yield* MessageV2.page({ sessionID: input.sessionID, limit: PRUNE_PAGE, before }).pipe(
          Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed(undefined)),
        )
        if (!page) return
        const result = scanPrunePage({ messages: page.items, scan, protect: PRUNE_PROTECT, estimate: Token.estimate })
        targets.push(...result.targets)
        scan = result.scan
        if (!page.more || !page.cursor) break
        before = page.cursor
      }

      const pruned = scan.pruned
      log.info("found", { pruned, total: scan.total })
      if (pruned > PRUNE_MINIMUM) {
        for (const part of targets) {
          if (part.state.status === "completed") {
            part.state.time.compacted = Date.now()
            yield* session.updatePart(part)
          }
        }
        log.info("pruned", { reason, count: targets.length })
      }
    })

    const processCompaction = Effect.fn("SessionCompaction.process")(function* (input: {
      parentID: MessageID
      messages: MessageV2.WithParts[]
      sessionID: SessionID
      auto: boolean
      overflow?: boolean
    }) {
      const parent = input.messages.findLast((m) => m.info.id === input.parentID)
      if (!parent || parent.info.role !== "user") {
        throw new Error(`Compaction parent must be a user message: ${input.parentID}`)
      }
      const userMessage = parent.info
      const compactionPart = parent.parts.find((part): part is MessageV2.CompactionPart => part.type === "compaction")

      let messages = input.messages
      let replay:
        | {
            info: MessageV2.User
            parts: MessageV2.Part[]
          }
        | undefined
      if (input.overflow !== undefined) {
        const idx = input.messages.findIndex((m) => m.info.id === input.parentID)
        for (let i = idx - 1; i >= 0; i--) {
          const msg = input.messages[i]
          if (msg.info.role === "user" && !msg.parts.some((p) => p.type === "compaction")) {
            replay = { info: msg.info, parts: msg.parts }
            messages = input.messages.slice(0, i)
            break
          }
        }
        const hasContent =
          replay && messages.some((m) => m.info.role === "user" && !m.parts.some((p) => p.type === "compaction"))
        if (!hasContent) {
          replay = undefined
          messages = input.messages
        }
      }

      const agent = yield* agents.get("compaction")
      const model = agent.model
        ? yield* provider.getModel(agent.model.providerID, agent.model.modelID).pipe(Effect.orDie)
        : yield* provider.getModel(userMessage.model.providerID, userMessage.model.modelID).pipe(Effect.orDie)
      const cfg = yield* config.get()
      const history = compactionPart && messages.at(-1)?.info.id === input.parentID ? messages.slice(0, -1) : messages
      const prior = completedCompactions(history)
      const hidden = new Set(prior.flatMap((item) => [item.userIndex, item.assistantIndex]))
      const previousSummary = prior.at(-1)?.summary
      const selected = yield* select({
        messages: history.filter((_, index) => !hidden.has(index)),
        cfg,
        model,
      })
      // Allow plugins to inject context or replace compaction prompt.
      const compacting = yield* plugin.trigger(
        "experimental.session.compacting",
        { sessionID: input.sessionID },
        { context: [], prompt: undefined },
      )
      const nextPrompt = compacting.prompt ?? buildPrompt({ previousSummary, context: compacting.context })
      // Shallow projection instead of a deep clone: the clone doubled the whole
      // head (every text and tool output) at the moment the process is already
      // near its memory ceiling. Bodies stay by reference; see compaction-head.
      const msgs = projectHead(selected.head)
      yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: msgs })
      const modelMessages = yield* MessageV2.toModelMessagesEffect(msgs, model, {
        stripMedia: true,
        toolOutputMaxChars: TOOL_OUTPUT_MAX_CHARS,
      })
      const tokens = Token.estimate(JSON.stringify(modelMessages))
      const ctx = yield* InstanceState.context
      const msg: MessageV2.Assistant = {
        id: MessageID.ascending(),
        role: "assistant",
        parentID: input.parentID,
        sessionID: input.sessionID,
        mode: "compaction",
        agent: "compaction",
        variant: userMessage.model.variant,
        summary: true,
        path: {
          cwd: ctx.directory,
          root: ctx.worktree,
        },
        cost: 0,
        tokens: {
          output: 0,
          input: 0,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        modelID: model.id,
        providerID: model.providerID,
        time: {
          created: Date.now(),
        },
      }
      yield* session.updateMessage(msg)
      const processor = yield* processors.create({
        assistantMessage: msg,
        sessionID: input.sessionID,
        model,
      })
      const result = KiloCompactionChunks.needed({ cfg, model, tokens, outputTokenMax: flags.outputTokenMax })
        ? "compact"
        : yield* KiloCompactionPayloadRecovery.process({
            processor,
            user: userMessage,
            agent,
            sessionID: input.sessionID,
            model,
            messages: modelMessages,
            prompt: nextPrompt,
            recovery: selected.head,
            updateMessage: session.updateMessage,
            updatePart: session.updatePart,
          })

      const fallback = KiloCompactionChunks.eligible({
        result,
        error: processor.message.error ?? processor.compactError?.(),
      })
        ? yield* KiloCompactionChunks.process({
            processors,
            session,
            user: userMessage,
            agent,
            sessionID: input.sessionID,
            model,
            cfg,
            outputTokenMax: flags.outputTokenMax,
            messages: selected.head,
            prompt: nextPrompt,
            target: processor.message,
            updateMessage: session.updateMessage,
            updatePart: session.updatePart,
          })
        : result
      if (fallback === "compact") {
        processor.message.error = new MessageV2.ContextOverflowError({
          message: replay
            ? "Conversation history too large to compact - exceeds model context limit"
            : "Session too large to compact - context exceeds model limit even after stripping media",
        }).toObject()
        processor.message.finish = "error"
        yield* session.updateMessage(processor.message)
        return "stop"
      }

      if (compactionPart && selected.tail_start_id && compactionPart.tail_start_id !== selected.tail_start_id) {
        yield* session.updatePart({
          ...compactionPart,
          tail_start_id: selected.tail_start_id,
        })
      }

      if (fallback === "continue" && input.auto) {
        if (replay) {
          replay = yield* KiloCompactionChunks.replay({
            processors,
            session,
            user: userMessage,
            agent,
            sessionID: input.sessionID,
            model,
            cfg,
            outputTokenMax: flags.outputTokenMax,
            messages: selected.head,
            prompt: nextPrompt,
            target: processor.message,
            updateMessage: session.updateMessage,
            updatePart: session.updatePart,
            replay,
          })
          const original = replay.info
          const replayMsg = yield* session.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID: input.sessionID,
            time: { created: Date.now() },
            agent: original.agent,
            model: original.model,
            format: original.format,
            tools: original.tools,
            system: original.system,
          })
          NoCowboySessionPromptQueue.retarget(input.sessionID, replayMsg.id)
          for (const part of replay.parts) {
            if (part.type === "compaction") continue
            const replayPart =
              input.overflow && part.type === "file" && MessageV2.isMedia(part.mime)
                ? { type: "text" as const, text: `[Attached ${part.mime}: ${part.filename ?? "file"}]` }
                : part
            yield* session.updatePart({
              ...replayPart,
              id: PartID.ascending(),
              messageID: replayMsg.id,
              sessionID: input.sessionID,
            })
          }
        }

        if (!replay) {
          const info = yield* provider.getProvider(userMessage.model.providerID)
          if (
            (yield* plugin.trigger(
              "experimental.compaction.autocontinue",
              {
                sessionID: input.sessionID,
                agent: userMessage.agent,
                model: yield* provider
                  .getModel(userMessage.model.providerID, userMessage.model.modelID)
                  .pipe(Effect.orDie),
                provider: {
                  source: info.source,
                  info,
                  options: info.options,
                },
                message: userMessage,
                overflow: input.overflow === true,
              },
              { enabled: true },
            )).enabled
          ) {
            const continueMsg = yield* session.updateMessage({
              id: MessageID.ascending(),
              role: "user",
              sessionID: input.sessionID,
              time: { created: Date.now() },
              agent: userMessage.agent,
              model: userMessage.model,
            })
            NoCowboySessionPromptQueue.retarget(input.sessionID, continueMsg.id)
            const text =
              (input.overflow
                ? "The previous request exceeded the provider's size limit due to large media attachments. The conversation was compacted and media files were removed from context. If the user was asking about attached images or files, explain that the attachments were too large to process and suggest they try again with smaller or fewer files.\n\n"
                : "") +
              "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed."
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: continueMsg.id,
              sessionID: input.sessionID,
              type: "text",
              // Internal marker for auto-compaction followups so provider plugins
              // can distinguish them from manual post-compaction user prompts.
              // This is not a stable plugin contract and may change or disappear.
              metadata: { compaction_continue: true },
              synthetic: true,
              text,
              time: {
                start: Date.now(),
                end: Date.now(),
              },
            })
          }
        }
      }

      if (processor.message.error) return "stop"
      if (fallback === "continue") {
        const summary = summaryText(
          (yield* session.messages({ sessionID: input.sessionID }).pipe(Effect.orDie)).find(
            (item) => item.info.id === msg.id,
          ) ?? {
            info: msg,
            parts: [],
          },
        )
        if (flags.experimentalEventSystem) {
          yield* events.publish(SessionEvent.Compaction.Ended, {
            sessionID: input.sessionID,
            timestamp: DateTime.makeUnsafe(Date.now()),
            text: summary ?? "",
            include: selected.tail_start_id,
          })
        }
        const parent = NoCowboySession.resolveParent(input.sessionID)
        const found = NoCowboySession.resolveRoot(input.sessionID)
        const root = parent ? (found === input.sessionID ? parent : found) : input.sessionID
        const workspace = yield* InstanceState.context
        SessionExport.compaction({
          sessionId: input.sessionID,
          rootSessionId: root,
          parentSessionId: parent,
          requestId: msg.id,
          workspaceKey: workspace.directory,
          input: {
            inputMessagesSnapshot: modelMessages,
            // The export worker deletes `selectedContext` before storing the
            // envelope (worker/handlers.ts), so sending the head only bought a
            // deep clone of the entire history per compaction. Not sent.
            previousSummary,
            prompt: nextPrompt,
            tailStartId: selected.tail_start_id,
          },
          output: {
            summary: summary ?? "",
            assistantMessageId: msg.id,
          },
          modelId: model.id,
          durationMs: Math.max(0, Date.now() - msg.time.created),
          usage: {
            inputTokens: processor.message.tokens.input,
            outputTokens: processor.message.tokens.output,
          },
        })
        yield* prune({ sessionID: input.sessionID, reason: "post-compaction" })
        yield* bus.publish(Event.Compacted, { sessionID: input.sessionID })
      }
      return fallback
    })

    const createMarker = Effect.fn("SessionCompaction.createMarker")(function* (input: {
      sessionID: SessionID
      agent: string
      model: { providerID: ProviderID; modelID: ModelID }
      auto: boolean
      overflow?: boolean
      idle?: boolean
    }) {
      const msg = yield* session.updateMessage({
        id: MessageID.ascending(),
        role: "user",
        model: input.model,
        sessionID: input.sessionID,
        agent: input.agent,
        time: { created: Date.now() },
      })
      yield* session.updatePart({
        id: PartID.ascending(),
        messageID: msg.id,
        sessionID: msg.sessionID,
        type: "compaction",
        auto: input.auto,
        overflow: input.overflow,
        idle: input.idle,
      })
      NoCowboySessionPromptQueue.retarget(input.sessionID, msg.id)
      if (flags.experimentalEventSystem) {
        yield* events.publish(SessionEvent.Compaction.Started, {
          sessionID: input.sessionID,
          timestamp: DateTime.makeUnsafe(Date.now()),
          reason: input.auto ? "auto" : "manual",
        })
      }
      return msg
    })

    const create = Effect.fn("SessionCompaction.create")(function* (input: {
      sessionID: SessionID
      agent: string
      model: { providerID: ProviderID; modelID: ModelID }
      auto: boolean
      overflow?: boolean
    }) {
      yield* createMarker(input)
    })

    const idleInFlight = Effect.fn("SessionCompaction.idleInFlight")(function* (sessionID: SessionID) {
      return idleRuns.has(sessionID)
    })

    const awaitIdle = Effect.fn("SessionCompaction.awaitIdle")(function* (sessionID: SessionID) {
      const gate = idleRuns.get(sessionID)
      if (!gate) return
      yield* Deferred.await(gate)
    })

    const parentWindowFor = Effect.fn("SessionCompaction.parentWindow")(function* (
      parentID: string,
      cfg: Config.Info,
    ) {
      const messages = yield* session.messages({ sessionID: SessionID.make(parentID) }).pipe(
        Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed([] as MessageV2.WithParts[])),
      )
      const user = messages.findLast((msg) => msg.info.role === "user")
      if (!user || user.info.role !== "user") return undefined
      return yield* provider
        .getModel(user.info.model.providerID, user.info.model.modelID)
        .pipe(
          Effect.map((model) =>
            IdleCompaction.window({
              cfg,
              model,
              subagent: false,
              outputTokenMax: flags.outputTokenMax,
            }),
          ),
          Effect.catch(() => Effect.succeed(undefined)),
        )
    })

    const idle = Effect.fn("SessionCompaction.idle")(function* (input: {
      sessionID: SessionID
      now?: number
      parentWindow?: number
      idleMs?: number
    }) {
      const skipped = (reason: IdleCompaction.SkipReason): IdleCompaction.Result => ({ compacted: false, reason })
      const cfg = yield* config.get()
      const settings = IdleCompaction.settings({ cfg })
      if (!settings.enabled || settings.idleMs <= 0) return skipped("disabled")
      if (idleRuns.has(input.sessionID)) return skipped("in-flight")

      const now = input.now ?? Date.now()
      const idleMs =
        input.idleMs !== undefined && input.idleMs > 0 ? Math.min(input.idleMs, settings.idleMs) : settings.idleMs
      const lastActivityAt = yield* activity.lastActivityAt(input.sessionID)
      const messages = yield* session
        .messages({ sessionID: input.sessionID })
        .pipe(Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed([] as MessageV2.WithParts[])))
      const lastUser = messages.findLast((msg) => msg.info.role === "user")
      if (!lastUser || lastUser.info.role !== "user") return skipped("no-model")
      const user = lastUser.info

      const parentID = NoCowboySession.resolveParent(input.sessionID)
      const subagent = parentID !== undefined
      const model = yield* provider
        .getModel(user.model.providerID, user.model.modelID)
        .pipe(Effect.orDie)
      const parentWindow =
        input.parentWindow ?? (subagent ? yield* parentWindowFor(parentID, cfg) : undefined)
      const window = IdleCompaction.window({
        cfg,
        model,
        subagent,
        parentWindow,
        outputTokenMax: flags.outputTokenMax,
      })
      const decision = IdleCompaction.decide({
        enabled: true,
        window,
        alreadyCompacted: IdleCompaction.alreadyCompacted(messages),
        lastActivityAt,
        now,
        idleMs,
        tokens: IdleCompaction.latestTokens(messages),
      })
      if (!decision.compact) return skipped(decision.reason)

      const gate = yield* Deferred.make<void>()
      idleRuns.set(input.sessionID, gate)
      return yield* Effect.ensuring(
        Effect.gen(function* () {
          const marker = yield* createMarker({
            sessionID: input.sessionID,
            agent: user.agent,
            model: user.model,
            auto: true,
            idle: true,
          })
          const after = yield* session.messages({ sessionID: input.sessionID }).pipe(Effect.orDie)
          const outcome = yield* processCompaction({
            parentID: marker.id,
            messages: after,
            sessionID: input.sessionID,
            auto: false,
          })
          if (outcome === "stop") return skipped("failed")
          return {
            compacted: true,
            reason: "compact",
            cacheExpired: IdleCompaction.promptCacheExpired({
              lastActivityAt,
              now,
              cacheTtlMs: settings.cacheTtlMs,
            }),
          } satisfies IdleCompaction.Result
        }),
        Deferred.succeed(gate, undefined).pipe(
          Effect.ignore,
          Effect.andThen(Effect.sync(() => idleRuns.delete(input.sessionID))),
        ),
      )
    })

    return Service.of({
      isOverflow,
      prune,
      process: (input) => processCompaction(input).pipe(Effect.orDie),
      create,
      idle,
      idleInFlight,
      awaitIdle,
    })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(Provider.defaultLayer),
    Layer.provide(Session.defaultLayer),
    Layer.provide(SessionProcessor.defaultLayer),
    Layer.provide(Agent.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(Bus.layer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(RuntimeFlags.defaultLayer),
    Layer.provide(EventV2Bridge.defaultLayer),
    Layer.provide(Activity.defaultLayer),
  ),
)

export * as SessionCompaction from "./compaction"
