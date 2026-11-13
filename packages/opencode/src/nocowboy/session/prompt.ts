import path from "path"
import fs from "fs/promises"
import { StringDecoder } from "string_decoder"
import { Cause, Effect, Exit } from "effect"
import { SessionID, PartID } from "@/session/schema"
import { ModelID, ProviderID } from "@/provider/schema"
import { MessageV2 } from "@/session/message-v2"
import { Session } from "@/session/session"
import { Agent } from "@/agent/agent"
import { Instance } from "@/nocowboy/instance"
import type { SessionStatus } from "@/session/status"
import { Flag } from "@nocowboy/core/flag/flag"
import { PlanFollowup } from "@/nocowboy/plan-followup"
import { PlanFile } from "@/nocowboy/plan-file"
import { isPlanningAgent } from "@/nocowboy/agent/roles"
import { NoCowboySession } from "@/nocowboy/session"
import { NoCowboySessionMessageOrder } from "@/nocowboy/session/message-order"
import { Permission } from "@/permission"
import { Question } from "@/question"
import { environmentDetails, type EditorContext } from "@/nocowboy/editor-context"
import { Identifier } from "@/id/id"
import { Filesystem } from "@/util/filesystem"
import { InstanceState } from "@/effect/instance-state"
import NATIVE_PLAN_PROMPT from "@/nocowboy/session/native-plan-prompt.txt"
import CODE_SWITCH from "@/session/prompt/code-switch.txt"
import {
  DEFAULT_MAX_TURNS,
  DEFAULT_ROADMAP_PARALLEL,
  GoalService,
  ROADMAP_PARALLEL_MAX,
  UNBOUNDED_MAX_TURNS,
  formatMaxTurns,
  roadmapParallel,
} from "@/nocowboy/session/goal"
import { Provider } from "@/provider/provider"
import * as Log from "@nocowboy/core/util/log"
import {
  BudgetExceededError,
  decideBudget,
  describeBudget,
  evaluateBudget,
  type BudgetConfig,
} from "@/nocowboy/budget"

const log = Log.create({ service: "session.budget" })

export namespace NoCowboySessionPrompt {
  const modes = ["architect", "planner", "reviewer"]

  export function titleID(sessionID: SessionID) {
    return `title-${sessionID}`
  }

  function mode(name: string) {
    return name.toLowerCase()
  }

  function planning(input: { name: string; options?: Record<string, unknown> }) {
    // Only `planner` owns the plan-file / plan_exit contract. `architect` is NOT
    // plan-like: it designs and answers architecture questions, so receiving
    // "write the plan file, then call plan_exit" on every turn made it debate
    // whether to use a plan at all instead of answering the question. `reviewer`
    // only verifies other agents' output and stays out of the plan stage too.
    return isPlanningAgent(mode(input.name))
  }

  /**
   * Pick the model for a prompt. Prefers an explicit override, then the
   * agent's configured model, then its `fallback_model`, then the session
   * model — so an unavailable agent model degrades instead of hard-failing.
   */
  /**
   * Apply the per-session cost budget to a resolved model.
   *
   * The session row already tracks cumulative cost and tokens, so this only
   * needs the running totals: under the cap the model passes through, near it we
   * log a warning, and past it we either swap in the configured cheaper model or
   * fail the turn with `BudgetExceededError`.
   */
  export function applyBudget(input: {
    model: { providerID: ProviderID; modelID: ModelID }
    costUsd: number
    tokens: number
    budget?: BudgetConfig
    available: (model: { providerID: ProviderID; modelID: ModelID }) => Effect.Effect<boolean>
  }): Effect.Effect<{ providerID: ProviderID; modelID: ModelID }, InstanceType<typeof BudgetExceededError>> {
    return Effect.gen(function* () {
      const evaluation = evaluateBudget({ costUsd: input.costUsd, tokens: input.tokens, budget: input.budget })
      const decision = decideBudget(evaluation, input.budget)
      if (decision === "allow") return input.model
      if (decision === "warn") {
        log.warn(describeBudget(evaluation, input.budget))
        return input.model
      }
      if (decision === "downgrade") {
        const target = Provider.parseModel(input.budget!.downgrade_model!)
        if (yield* input.available(target)) {
          log.warn(`session budget exceeded — downgrading ${input.model.providerID}/${input.model.modelID} to ${target.providerID}/${target.modelID}`)
          return { providerID: target.providerID, modelID: target.modelID }
        }
        log.warn(`session budget exceeded — downgrade target ${target.providerID}/${target.modelID} unavailable`)
      }
      return yield* Effect.fail(
        new BudgetExceededError({
          message: describeBudget(evaluation, input.budget),
          kind: evaluation.kind ?? "cost",
          spent: evaluation.spent,
          limit: evaluation.limit,
        }),
      )
    })
  }

  export function resolveAgentModel(input: {
    agent: {
      model?: { providerID: ProviderID; modelID: ModelID }
      fallbackModel?: { providerID: ProviderID; modelID: ModelID }
    }
    explicit?: { providerID: ProviderID; modelID: ModelID }
    current: () => Effect.Effect<{ providerID: ProviderID; modelID: ModelID }>
    available: (model: { providerID: ProviderID; modelID: ModelID }) => Effect.Effect<boolean>
  }): Effect.Effect<{ providerID: ProviderID; modelID: ModelID }> {
    return Effect.gen(function* () {
      if (input.explicit) return input.explicit
      if (input.agent.model) {
        if (yield* input.available(input.agent.model)) return input.agent.model
        if (input.agent.fallbackModel && (yield* input.available(input.agent.fallbackModel))) {
          return input.agent.fallbackModel
        }
      }
      return yield* input.current()
    })
  }

  /**
   * Determines whether the plan follow-up prompt should be shown.
   * Checks if the plan_exit tool was called in the last assistant turn.
   * Exported so tests can verify the logic independently.
   */
  export function shouldAskPlanFollowup(input: { messages: MessageV2.WithParts[]; abort: AbortSignal }) {
    if (input.abort.aborted) return false
    if (!["cli", "vscode", "jetbrains"].includes(Flag.NOCOWBOY_CLIENT)) return false
    const idx = input.messages.findLastIndex((m) => m.info.role === "user")
    return input.messages
      .slice(idx + 1)
      .some((msg) =>
        msg.parts.some((p) => p.type === "tool" && p.tool === "plan_exit" && p.state.status === "completed"),
      )
  }

  /**
   * Checks for plan follow-up and asks the user if needed.
   * Returns "continue" if the loop should continue, "break" otherwise.
   */
  export async function askPlanFollowup(input: {
    sessionID: SessionID
    messages: MessageV2.WithParts[]
    abort: AbortSignal
    question: Pick<Question.Interface, "ask" | "list" | "reject">
  }): Promise<"continue" | "break"> {
    if (!shouldAskPlanFollowup({ messages: input.messages, abort: input.abort })) return "break"
    const ask = Instance.bind(PlanFollowup.ask)
    const action = await ask({
      sessionID: input.sessionID,
      messages: input.messages,
      abort: input.abort,
      // Keep the request in the listener-local Question service so HTTP replies can resolve it.
      question: {
        ask: Instance.bind((request: Parameters<Question.Interface["ask"]>[0]) =>
          Effect.runPromise(input.question.ask(request)),
        ),
        list: Instance.bind(() => Effect.runPromise(input.question.list())),
        reject: Instance.bind((requestID: Parameters<Question.Interface["reject"]>[0]) =>
          Effect.runPromise(input.question.reject(requestID)),
        ),
      },
    })
    return action === "continue" ? "continue" : "break"
  }

  export function abortPlanFollowup(sessionID: SessionID) {
    return PlanFollowup.abort(sessionID)
  }

  export const recoverDanglingAssistant = Effect.fn("NoCowboySessionPrompt.recoverDanglingAssistant")(function* (input: {
    sessionID: SessionID
    status: Pick<SessionStatus.Interface, "get">
    sessions: Pick<Session.Interface, "messages" | "removeMessage">
  }) {
    const state = yield* input.status.get(input.sessionID)
    if (state.type !== "idle") return

    const msgs = yield* input.sessions.messages({ sessionID: input.sessionID, limit: 2 })
    const tail = msgs.at(-1)
    if (!tail || tail.info.role !== "assistant") return
    if (tail.parts.length > 0 || tail.info.finish || tail.info.error) return

    const prev = msgs.at(-2)
    if (!prev || prev.info.role !== "user") return
    if (tail.info.parentID !== prev.info.id) return

    yield* input.sessions.removeMessage({ sessionID: input.sessionID, messageID: tail.info.id })
  })

  export const recoverProviderFinishError = Effect.fn("NoCowboySessionPrompt.recoverProviderFinishError")(
    function* (input: {
      sessionID: SessionID
      status: Pick<SessionStatus.Interface, "get">
      sessions: Pick<Session.Interface, "messages" | "removeMessage">
    }) {
      const state = yield* input.status.get(input.sessionID)
      if (state.type !== "idle") return

      const msgs = yield* input.sessions.messages({ sessionID: input.sessionID, limit: 2 })
      const tail = msgs.at(-1)
      if (!tail || tail.info.role !== "assistant") return
      if (tail.info.finish !== "error" || tail.info.error) return
      if (!tail.parts.some((part) => part.type === "step-finish" && part.reason === "error")) return

      const prev = msgs.at(-2)
      if (!prev || prev.info.role !== "user") return
      if (tail.info.parentID !== prev.info.id) return

      yield* input.sessions.removeMessage({ sessionID: input.sessionID, messageID: tail.info.id })
    },
  )

  export function guardPermissions(input: {
    agent: { name: string; permission: Permission.Ruleset }
    session: Pick<Session.Info, "permission">
  }) {
    const rules = input.session.permission ?? []
    // agent.permission is the role authority for EVERY agent — not only the
    // read-only trio. Session toggles mirror the LAST role the user selected; on
    // a routed turn (#route, no new user message) they are stale, so the
    // previous role ceiling (auto edit deny) must not leak into the target
    // role (worker allows every tool). Order matters: explicit session denies
    // apply first (they can only narrow), the role permission is the body, and
    // explicit session ALLOWS apply last so a user/YOLO grant (`*: allow`) is
    // never dropped by a role's built-in `ask`. A read-only ceiling is still
    // enforced separately through `hardPermissions`/`hardRuleset`, so an allow
    // here cannot lift architect/planner/reviewer past their own deny.
    return Permission.merge(
      rules.filter((rule) => rule.action === "deny"),
      input.agent.permission,
      rules.filter((rule) => rule.action === "allow"),
    )
  }

  export function hardPermissions(input: { agent: { name: string; permission: Permission.Ruleset } }) {
    if (!modes.includes(mode(input.agent.name))) return
    return input.agent.permission
  }

  export function mergeToolPermissions(input: { existing: Permission.Ruleset; toggles: Permission.Ruleset }) {
    const names = new Set(input.toggles.map((rule) => rule.permission))
    return [...input.existing.filter((rule) => !names.has(rule.permission)), ...input.toggles]
  }

  export const askPermission = Effect.fn("NoCowboySessionPrompt.askPermission")(function* (input: {
    permission: Pick<Permission.Interface, "ask">
    agents: Pick<Agent.Interface, "get">
    sessions: Pick<Session.Interface, "get">
    agent: Agent.Info
    session: Session.Info
    request: Omit<Permission.AskInput, "ruleset" | "hardRuleset">
  }) {
    const agent = (yield* input.agents.get(input.agent.name)) ?? input.agent
    const session = yield* input.sessions
      .get(input.session.id)
      .pipe(Effect.catchCause(() => Effect.succeed(input.session)))
    yield* input.permission.ask({
      ...input.request,
      ruleset: Permission.merge(agent.permission, guardPermissions({ agent, session })),
      hardRuleset: hardPermissions({ agent }),
    })
  })

  /**
   * Mutable cache for environment details, keyed by user message ID
   * so it recomputes when a new user message arrives.
   */
  export interface EnvCache {
    block?: string
    user?: string
  }

  /**
   * Ephemerally injects dynamic editor context (visible files, open tabs, etc.)
   * into the last user message. Caches the result per user message ID so repeated
   * loop iterations produce byte-identical messages (prompt caching).
   */
  export function injectEditorContext(input: {
    msgs: MessageV2.WithParts[]
    lastUser: MessageV2.User
    sessionID: SessionID
    cache: EnvCache
  }) {
    if (input.cache.user !== input.lastUser.id) {
      const ctx = (() => {
        try {
          return Instance.current
        } catch {
          return undefined
        }
      })()
      input.cache.block = environmentDetails({
        ...input.lastUser.editorContext,
        ...(ctx ? { directory: ctx.directory, worktree: ctx.worktree } : {}),
      })
      input.cache.user = input.lastUser.id
    }
    if (!input.cache.block) return
    const idx = input.msgs.findLastIndex((m) => m.info.role === "user")
    if (idx === -1) return
    input.msgs[idx] = {
      ...input.msgs[idx],
      parts: [
        ...input.msgs[idx].parts,
        {
          id: PartID.make(Identifier.ascending("part")),
          sessionID: input.sessionID,
          messageID: input.msgs[idx].info.id,
          type: "text",
          text: input.cache.block,
          synthetic: true,
        } satisfies MessageV2.TextPart,
      ],
    }
  }

  /**
   * Creates StringDecoder-based helpers for shell stdout/stderr that correctly
   * handle multi-byte UTF-8 characters split across chunks.
   */
  export function createShellDecoders() {
    const stdout = new StringDecoder("utf8")
    const stderr = new StringDecoder("utf8")
    return {
      /** Decode a chunk from the given stream. */
      write(stream: "stdout" | "stderr", chunk: Buffer) {
        return stream === "stdout" ? stdout.write(chunk) : stderr.write(chunk)
      },
      /** Flush any trailing buffered bytes from both decoders. */
      flush() {
        return stdout.end() + stderr.end()
      },
    }
  }

  /**
   * Ensures the plan file directory exists. Pre-checks with `Filesystem.isDir`
   * because `fs.mkdir(recursive: true)` still throws `EEXIST` on Windows
   * OneDrive ReparsePoint directories in some Node versions (kilocode#9755).
   */
  export async function ensurePlanDir(dir: string) {
    if (await Filesystem.isDir(dir)) return
    await fs.mkdir(dir, { recursive: true })
  }

  /**
   * Injects plan-specific reminders into the user message when using the plan agent.
   * Ensures the plan file directory exists and tells the agent where to write.
   */
  export async function insertPlanReminders(input: {
    agent: { name: string; options?: Record<string, unknown> }
    session: Session.Info
    userMessage: MessageV2.WithParts
    messages?: MessageV2.WithParts[]
  }) {
    if (!planning(input.agent)) return
    const add = (text: string) =>
      input.userMessage.parts.push({
        id: PartID.ascending(),
        messageID: input.userMessage.info.id,
        sessionID: input.userMessage.info.sessionID,
        type: "text",
        text,
        synthetic: true,
      })

    // keep bind(): inside Effect.promise the project context is lost, so Instance.current throws without it
    const ctx = Instance.bind(() => Instance.current)()
    const plan = Session.plan(input.session, ctx)

    if (mode(input.agent.name) === "planner") add(NATIVE_PLAN_PROMPT)

    const file = input.messages ? PlanFile.latest(input.messages) : undefined
    const saved = PlanFile.resolve(file, ctx)
    const target = saved ?? plan
    const time = input.session.time.created
    const dir = path.dirname(target)
    if (saved && !(await Filesystem.exists(target))) await ensurePlanDir(dir)

    const info = saved
      ? `The current saved plan file is ${target}. Read and edit this file when refining the plan.`
      : `Use any exact plan file path from user or project instructions unchanged. If only a directory is specified, create the plan there; otherwise create it in ${dir}. For generated filenames, use ${time}-<concise-kebab-case-suffix>.md, choosing the suffix from the plan details, for example ${time}-database-cache-plan.md.`
    const body = [
      "## Plan File",
      info,
      "Use the chosen plan path as the main plan file. Do not write or edit other files unless the user explicitly asks and your permissions allow it.",
      "Project/user instructions about plan location (for example plans/ or .plans/) are authorized when permissions allow them; they do not conflict with this reminder. When finalizing, call plan_exit with the path of the plan file you wrote.",
      "When you've presented the final plan, write the main plan file and call plan_exit with the path. The system shows a dialog for the user to choose implementation or continue refining — do not ask these questions as text.",
    ].join("\n")
    add(`<system-reminder>\n${body}\n</system-reminder>`)
  }

  /**
   * Returns the CODE_SWITCH prompt text (plan-to-code transition).
   * Used when switching from plan agent to code agent.
   */
  export const CODE_SWITCH_TEXT = CODE_SWITCH

  /**
   * Determines the close reason for a session turn.
   * Checks for an explicit reason first (e.g. set on error during runLoop),
   * then falls back to inspecting the Effect exit value.
   */
  export function resolveCloseReason(input: {
    sessionID: string
    closeReasons: Map<string, NoCowboySession.CloseReason>
    exit: Exit.Exit<any, any>
  }): NoCowboySession.CloseReason {
    const explicit = input.closeReasons.get(input.sessionID)
    input.closeReasons.delete(input.sessionID)
    if (explicit) return explicit
    if (Exit.isFailure(input.exit)) {
      return Cause.hasInterruptsOnly(input.exit.cause) ? "interrupted" : "error"
    }
    return "completed"
  }

  /**
   * Maximum number of compactions attempted within a single turn before we
   * surface an exhaustion error. Three is enough to cover a normal overflow
   * compaction plus a summary-self-overflow retry without spinning forever.
   */
  export const MAX_COMPACTION_ATTEMPTS = 3

  /**
   * Guards a compaction attempt. When the attempt count has already reached
   * `MAX_COMPACTION_ATTEMPTS`, marks the close reason as `"error"`, attaches a
   * `ContextOverflowError` to the assistant message (if provided), and returns
   * `{ exhausted: true }` so callers can break out of the loop. Otherwise
   * returns `{ exhausted: false }`.
   */
  export function guardCompactionAttempt(input: {
    sessionID: string
    attempts: number
    closeReasons: Map<string, NoCowboySession.CloseReason>
    message?: MessageV2.Assistant
  }) {
    if (input.attempts < MAX_COMPACTION_ATTEMPTS) return { exhausted: false as const }
    const error = new MessageV2.ContextOverflowError({
      message: `Compaction exhausted: context still exceeds model limits after ${MAX_COMPACTION_ATTEMPTS} attempts`,
    }).toObject()
    input.closeReasons.set(input.sessionID, "error")
    if (input.message) {
      // Preserve any pre-existing error/finish the caller already set; only fill in blanks.
      input.message.error ??= error
      input.message.finish ??= "error"
    }
    return { exhausted: true as const, error }
  }

  /**
   * Returns true when `msgs` contains at least one completed, error-free summary
   * assistant.
   */
  export function hasCompletedSummary(msgs: MessageV2.WithParts[]): boolean {
    return msgs.some((m) => m.info.role === "assistant" && m.info.summary === true && !!m.info.finish && !m.info.error)
  }

  /**
   * Returns a possibly-trimmed copy of `msgs` where everything earlier than the
   * newest completed summary's parent user message is dropped. Idempotent — a
   * second call on the already-trimmed list is a no-op.
   *
   * Complements the shared `MessageV2.filterCompacted`, which only breaks when
   * the summary's parent has a `compaction` part. Manual `/compact` and auto-
   * compactions dispatched against a plain text user produce summaries whose
   * parent is a text user; `filterCompacted` keeps the full pre-summary history
   * in that case, which is how the reference session ended up re-shipping
   * multi-MB base-64 images on every turn.
   *
   * If no completed summary is found, or the summary's parent is absent from
   * `msgs`, `msgs` is returned unchanged.
   */
  export function trimBeforeLastSummary(msgs: MessageV2.WithParts[]): MessageV2.WithParts[] {
    const summary = msgs.reduce<{ msg: MessageV2.WithParts; index: number } | undefined>((latest, msg, index) => {
      const info = msg.info
      if (info.role !== "assistant" || info.summary !== true || !info.finish || info.error) return latest
      if (!latest || NoCowboySessionMessageOrder.compare(msg, latest.msg, index, latest.index) > 0) return { msg, index }
      return latest
    }, undefined)
    if (!summary) return msgs
    const info = summary.msg.info
    if (info.role !== "assistant") return msgs
    const parentIdx = msgs.findIndex((m) => m.info.id === info.parentID)
    if (parentIdx === -1) return msgs
    return parentIdx === 0 ? msgs : msgs.slice(parentIdx)
  }

  /**
   * Returns a shallow-modified copy of `msgs` where every message before the
   * last real user turn has its media stripped:
   *   - `file` parts with an image/PDF MIME become placeholder `text` parts
   *     (same placeholder shape as `toModelMessagesEffect({ stripMedia: true })`).
   *   - Completed assistant `tool` parts keep their non-media attachments but
   *     drop image/PDF attachments.
   *
   * The cutoff anchors on the newest user message that carries at least one
   * non-synthetic part. Synthetic-only user turns — e.g. the `"Summarize the
   * task tool output above…"` message emitted by `handleSubtask` when a task
   * command continues a turn, or the auto-compaction continue prompt in
   * `compaction.process` — do not count as the current turn, so attachments
   * the user just sent before that handoff are preserved.
   *
   * Media in and after the cutoff is left alone so the model can still
   * analyse attachments the user just sent. Shallow copies only — input is
   * never mutated.
   */
  export function stripHistoricalMedia(msgs: MessageV2.WithParts[]): MessageV2.WithParts[] {
    const cutoff = msgs.findLastIndex(
      (m) => m.info.role === "user" && m.parts.some((p) => p.type !== "text" || !p.synthetic),
    )
    if (cutoff <= 0) return msgs
    return msgs.map((msg, idx) => {
      if (idx >= cutoff) return msg
      const parts = msg.parts.map((part) => {
        if (part.type === "file" && MessageV2.isMedia(part.mime)) {
          return {
            id: part.id,
            sessionID: part.sessionID,
            messageID: part.messageID,
            type: "text" as const,
            text: `[Attached ${part.mime}: ${part.filename ?? "file"}]`,
          } satisfies MessageV2.TextPart
        }
        if (part.type === "tool" && part.state.status === "completed" && part.state.attachments?.length) {
          const kept = part.state.attachments.filter((a) => !MessageV2.isMedia(a.mime))
          if (kept.length === part.state.attachments.length) return part
          return { ...part, state: { ...part.state, attachments: kept } }
        }
        return part
      })
      return { ...msg, parts }
    })
  }

  /**
   * Convenience wrapper: calls `stripHistoricalMedia` only when `msgs` contains
   * a completed summary. Keeps the main-prompt call site to a single line.
   */
  export function maybeStripHistoricalMedia(msgs: MessageV2.WithParts[]): MessageV2.WithParts[] {
    return hasCompletedSummary(msgs) ? stripHistoricalMedia(msgs) : msgs
  }

  /**
   * Handle the `/goal` command's status/clear subcommands without invoking the
   * LLM. Returns "handled" when the argument matched a subcommand, or "run"
   * when the agent should execute the goal normally.
   */
  export function handleGoalCommand(input: { sessionID: SessionID; arguments: string }):
    | { kind: "handled"; output: string }
    | { kind: "run" } {
    const arg = input.arguments.trim()
    const argv = arg.split(/\s+/).filter(Boolean)

    if (arg === "status" || arg === "") {
      const goal = GoalService.get(input.sessionID)
      if (!goal) {
        return { kind: "handled", output: "No active goal. Set one with /goal <condition>." }
      }
      const status = GoalService.exhausted(input.sessionID) ? "stopped (budget exhausted)" : "active"
      const mode = goal.auto ? "autopilot" : "manual"
      return {
        kind: "handled",
        output: `Goal: "${goal.condition}" — ${status} — ${mode} — turns: ${goal.react}/${formatMaxTurns(goal.maxTurns)}`,
      }
    }
    if (arg === "clear" || arg === "cancel" || arg === "stop") {
      GoalService.clear(input.sessionID)
      return { kind: "handled", output: "Goal cleared. Returning to normal interactive mode." }
    }

    // Parse flags out of the arguments so the condition is the remaining text.
    // `--auto` turns the goal into an autonomous run; `--max-turns N` sets the
    // budget. The goal is set deterministically here (the command handler),
    // not left to the model to remember.
    const auto = argv.some((token) => token === "--auto" || token === "-a")
    const { maxTurns, words } = parseMaxTurns(argv.filter((token) => token !== "--auto" && token !== "-a"))
    const condition = words.join(" ").trim()
    if (!condition) {
      return { kind: "handled", output: "No goal condition given. Usage: /goal [--auto] <condition>." }
    }
    GoalService.set(input.sessionID, condition, maxTurns ?? DEFAULT_MAX_TURNS, auto)
    return { kind: "run" }
  }

  /**
   * Default scope of a roadmap run (`/roadmap`).
   *
   * The scope is the roadmap file, not the repository's idea parking lot: the
   * backlog is not a queue and promoting an idea into docs/roadmap.json is a
   * separate human action. Saying it in the goal itself (not only in the
   * conductor template) keeps a resumed or re-armed run from reinterpreting the
   * backlog as remaining work.
   */
  export const DEFAULT_ROADMAP_SCOPE =
    "the roadmap (docs/roadmap.json): every planned and in-progress item is implemented, reviewer-verified, and marked done; docs/backlog/** is a triage parking lot, never part of this run"

  /**
   * Effective batch width. Parallel batches need one isolated worktree per
   * item; without isolation (`--no-isolate`) the run is always sequential,
   * whatever `--parallel` says — workers sharing the human's tree overwrite
   * each other. The stored `parallel` is kept so re-enabling isolation brings
   * the requested width back.
   */
  function roadmapWidth(isolate?: boolean, parallel?: number): number {
    return isolate === false ? 1 : roadmapParallel(parallel)
  }

  /** The run target plus the non-default isolation mode for the first turn. */
  function roadmapTarget(isolate?: boolean, parallel?: number): string {
    const mode = [
      ...(isolate === false
        ? ["ISOLATION OFF (--no-isolate): implement in the current workspace; parallel batches need isolation, so this run is sequential"]
        : []),
      ...(parallel && parallel > 1 ? [`PARALLEL ${parallel}: independent items may run at the same time, merges one at a time`] : []),
    ]
    return mode.length > 0 ? `${DEFAULT_ROADMAP_SCOPE}\n\nRun mode: ${mode.join("; ")}.` : DEFAULT_ROADMAP_SCOPE
  }

  /**
   * `/roadmap [--max-turns N]` — the *target* "finish the roadmap".
   *
   * This used to be `/autopilot` with no argument, which fused the autopilot
   * *mode* with the roadmap *target*: pressing the autopilot toggle silently
   * hijacked the session into "implement all of docs/roadmap.json", and a stray
   * click restarted the run from turn 0. The two are separate now: this command
   * owns the target, `handleAutopilotCommand` owns the mode.
   *
   * Completion is decided deterministically from docs/roadmap.json (not the LLM
   * judge) and the run is unbounded by turn count unless the caller asked for a
   * budget — so it crosses every roadmap stage instead of stopping at the first.
   */
  export function handleRoadmapCommand(input: {
    sessionID: SessionID
    arguments: string
    /**
     * Whether the project has a readable roadmap with at least one feature.
     * The command is reachable from every project (command palette / [FINISH
     * ROADMAP]), so the caller supplies the fact it already read; `undefined`
     * keeps the historical behaviour for callers that do not have a project
     * (tests, plain command wiring).
     */
    hasRoadmap?: boolean
    /**
     * A roadmap run already live in ANOTHER top-level session of this project.
     *
     * The run is workspace state (docs/roadmap.json + task worktrees), not
     * session state: starting a second one from a new task would re-send the
     * whole conductor template and make the model rediscover work that is
     * already in flight. The handler therefore hands the run over to this
     * session and answers `continue`, so the caller only has to deliver the
     * exact state (see Autopilot.resumeHandoff). `busy` refuses a handover
     * while the other session is mid-turn instead of running two conductors.
     */
    liveRun?: { sessionID: string; busy: boolean }
    /**
     * Result of the archive-on-start: finished features moved out of the active
     * plan before this command ran. When the active plan is now empty, the
     * answer explains that the roadmap is complete instead of pretending the
     * project has no roadmap.
     */
    archived?: { moved: number }
  }): { kind: "handled"; output: string } | { kind: "run"; arguments?: string } | { kind: "continue"; transferredFrom?: string } {
    const arg = input.arguments.trim()
    if (arg === "status") {
      const goal = GoalService.get(input.sessionID)
      if (!goal?.roadmap) {
        return { kind: "handled", output: "No roadmap run. Start one with /roadmap." }
      }
      const status = GoalService.exhausted(input.sessionID) ? "stopped (budget exhausted)" : "active"
      return {
        kind: "handled",
        output: `Roadmap run: "${goal.condition}" — ${status} — turns: ${goal.react}/${formatMaxTurns(goal.maxTurns)} — isolation: ${goal.isolate === false ? "off" : "on"} — parallel: ${roadmapWidth(goal.isolate, goal.parallel)}`,
      }
    }
    if (arg === "clear" || arg === "cancel" || arg === "stop") {
      GoalService.clear(input.sessionID)
      return { kind: "handled", output: "Roadmap run stopped. Returning to normal interactive mode." }
    }
    // Refuse to arm an unbounded roadmap goal in a project without a readable
    // roadmap. There is no deterministic completion signal there, so the run
    // would either judge-loop or let the conductor invent work in the human's
    // tree. `status`/`clear` above still work, so a stale goal can be cleared.
    if (input.hasRoadmap === false) {
      if ((input.archived?.moved ?? 0) > 0) {
        return {
          kind: "handled",
          output: `Roadmap complete: archived ${input.archived!.moved} finished feature(s) to docs/roadmap-finished.json. No unfinished features left to run.`,
        }
      }
      return {
        kind: "handled",
        output:
          "No roadmap to run: docs/roadmap.json is missing, unreadable, or has no features in this project. Create one with `nocowboy roadmap init`, or start a bounded run with /autopilot <scope>.",
      }
    }
    if (arg === "resume") {
      const goal = GoalService.get(input.sessionID)
      if (!goal?.roadmap) return { kind: "handled", output: "No active roadmap run to resume." }
      // Resuming re-sent the entire conductor template (16 KB of protocol) to a
      // run that was merely paused: the caller now delivers the exact state
      // instead (Autopilot.resumeHandoff), and the goal keeps its turn counter.
      GoalService.setAuto(input.sessionID, true)
      return { kind: "continue" }
    }

    const parsed = parseRoadmapOptions(arg.split(/\s+/).filter(Boolean))
    const { maxTurns } = parseMaxTurns(parsed.words)
    // Re-invoking `/roadmap` on a live run must never restart it (the same rule
    // as re-arming autopilot): an already-active roadmap run is left untouched —
    // only re-armed if it was paused. An explicit `--max-turns` is the one way to
    // deliberately restart with a new budget. This makes the palette entry and
    // the finish-roadmap (flag icon) button safe to press from any chat.
    const existing = GoalService.get(input.sessionID)
    if (existing?.roadmap && maxTurns === undefined) {
      // Isolation and parallelism are modes, not a new target: changing them on
      // a live run updates the goal in place instead of restarting it. Any
      // other re-invocation stays a no-op (the finish-roadmap (flag icon) button must be
      // safe to press from any chat).
      if (parsed.isolate !== undefined || parsed.parallel !== undefined) {
        const updated = GoalService.setRoadmapOptions(input.sessionID, {
          ...(parsed.isolate !== undefined ? { isolate: parsed.isolate } : {}),
          ...(parsed.parallel !== undefined ? { parallel: parsed.parallel } : {}),
        })
        const mode = `isolation: ${updated?.isolate === false ? "off" : "on"} — parallel: ${roadmapWidth(updated?.isolate, updated?.parallel)}`
        if (existing.auto) {
          return {
            kind: "handled",
            output: `Roadmap run mode updated — ${mode}. Turns: ${existing.react}/${formatMaxTurns(existing.maxTurns)}.`,
          }
        }
        GoalService.setAuto(input.sessionID, true)
        return { kind: "continue" }
      }
      if (existing.auto) {
        return {
          kind: "handled",
          output: `Roadmap run already active — turns: ${existing.react}/${formatMaxTurns(existing.maxTurns)}. Pause with /autopilot off, stop with /roadmap clear.`,
        }
      }
      // A paused run is resumed in place: the goal, its target and its turn
      // counter are kept, and the caller says exactly where the run is instead
      // of replaying the whole conductor template.
      GoalService.setAuto(input.sessionID, true)
      return { kind: "continue" }
    }
    // A roadmap run already exists in this project, in another session. Hand it
    // over instead of arming a second one: what the human is continuing is the
    // run, not the session, and a fresh run would re-send the whole template
    // and re-derive the state the harness already has.
    if (input.liveRun) {
      if (existing && !existing.roadmap) {
        return {
          kind: "handled",
          output:
            "This session already has a custom goal — clear it with /goal clear, or open the session that runs the roadmap.",
        }
      }
      if (input.liveRun.busy) {
        return {
          kind: "handled",
          output: `A roadmap run is already active in session ${input.liveRun.sessionID} — open it to continue. Starting a second run would duplicate the same roadmap work.`,
        }
      }
      const moved = GoalService.transfer(input.liveRun.sessionID, input.sessionID)
      if (moved) {
        // `/roadmap` is an explicit request to run: adopting a paused run
        // (after /autopilot off or a crash sweep) must arm it again, otherwise
        // the handoff turn runs once and silently stops.
        GoalService.setAuto(input.sessionID, true)
        return { kind: "continue", transferredFrom: input.liveRun.sessionID }
      }
    }
    const isolate = parsed.isolate ?? true
    // Without isolation the run is sequential. An explicit --parallel is still
    // stored (it becomes effective when isolation is re-enabled), but no width
    // is invented when the user only opted out of isolation — storing nothing
    // keeps `--isolate` later restoring the default batch.
    const parallel = parsed.parallel ?? (isolate ? DEFAULT_ROADMAP_PARALLEL : undefined)
    GoalService.set(
      input.sessionID,
      `Autopilot run complete: ${DEFAULT_ROADMAP_SCOPE}.`,
      maxTurns ?? UNBOUNDED_MAX_TURNS,
      true,
      true,
      isolate,
      parallel,
    )
    // The template's `$ARGUMENTS` is the run's target, so the conductor gets the
    // roadmap description even though `/roadmap` was invoked with no argument.
    return { kind: "run", arguments: roadmapTarget(isolate, roadmapWidth(isolate, parallel)) }
  }

  /**
   * `/autopilot [scope] [--max-turns N]` — the unattended *mode*.
   *
   * With no argument it arms autopilot on the goal that is already active and
   * leaves the target, budget and turn count untouched, so re-arming is
   * idempotent and never restarts a run. A scope argument is the one exception:
   * it starts a new custom goal under autopilot (the judged, bounded form).
   * "Finish the roadmap" is its own target, `/roadmap`.
   *
   * Sub-commands: `status`, `on`/`arm`, `off`/`pause`, `toggle`, `clear`,
   * `resume`, or `<scope> [--max-turns N]`.
   */
  export function handleAutopilotCommand(input: { sessionID: SessionID; arguments: string }):
    | { kind: "handled"; output: string }
    | { kind: "run"; arguments?: string } {
    const arg = input.arguments.trim()
    const noGoal = {
      kind: "handled" as const,
      output: "No goal to autopilot. Start one with /goal <condition>, or /roadmap to finish the roadmap.",
    }
    if (arg === "status") {
      const goal = GoalService.get(input.sessionID)
      if (!goal) {
        return {
          kind: "handled",
          output: "No autopilot run. Start a goal with /goal <condition>, or /roadmap to finish the roadmap.",
        }
      }
      const status = GoalService.exhausted(input.sessionID) ? "stopped (budget exhausted)" : "active"
      const mode = goal.auto ? "autopilot" : "manual (arm with /autopilot)"
      return {
        kind: "handled",
        output: `Autopilot: "${goal.condition}" — ${status} — ${mode} — turns: ${goal.react}/${formatMaxTurns(goal.maxTurns)}`,
      }
    }
    if (arg === "clear" || arg === "cancel" || arg === "stop") {
      GoalService.clear(input.sessionID)
      return { kind: "handled", output: "Autopilot stopped. Returning to normal interactive mode." }
    }
    if (arg === "off" || arg === "pause") {
      const goal = GoalService.setAuto(input.sessionID, false)
      if (!goal) return { kind: "handled", output: "No active run to pause." }
      return {
        kind: "handled",
        output: `Autopilot paused — goal kept: "${goal.condition}". Re-arm with /autopilot.`,
      }
    }
    if (arg === "toggle") {
      const goal = GoalService.get(input.sessionID)
      if (!goal) return noGoal
      if (goal.auto) {
        GoalService.setAuto(input.sessionID, false)
        return {
          kind: "handled",
          output: `Autopilot paused — goal kept: "${goal.condition}". Re-arm with /autopilot.`,
        }
      }
      GoalService.setAuto(input.sessionID, true)
      // The run is live in this process now: re-stamp a goal restored from a
      // previous server so the live-run rule sees it (see GoalService.touch).
      GoalService.touch(input.sessionID)
      return { kind: "run", arguments: goal.condition }
    }
    if (arg === "on" || arg === "arm") {
      const goal = GoalService.get(input.sessionID)
      if (!goal) return noGoal
      GoalService.setAuto(input.sessionID, true)
      GoalService.touch(input.sessionID)
      return { kind: "run", arguments: goal.condition }
    }
    if (arg === "resume") {
      // Resume an interrupted run WITHOUT resetting the goal or its budget.
      // Used after a restart (headless `run --continue`, or /autopilot resume).
      const goal = GoalService.get(input.sessionID)
      if (!goal?.auto) {
        return { kind: "handled", output: "No active autopilot run to resume." }
      }
      // Budget and progress untouched; only liveness/ownership re-stamped.
      GoalService.touch(input.sessionID)
      return { kind: "run", arguments: goal.condition }
    }

    const { maxTurns, words } = parseMaxTurns(arg.split(/\s+/).filter(Boolean))
    const scope = words.join(" ").trim()
    if (!scope) {
      // No scope is NOT "the whole roadmap" any more: autopilot is a mode, so it
      // arms the goal already active (target and budget untouched). A roadmap
      // target is started explicitly with /roadmap.
      const goal = GoalService.get(input.sessionID)
      if (!goal) return noGoal
      GoalService.setAuto(input.sessionID, true)
      GoalService.touch(input.sessionID)
      // The template's `$ARGUMENTS` is the target, so the conductor is told the
      // real condition instead of the empty argument list.
      return { kind: "run", arguments: goal.condition }
    }
    // A custom scope has no deterministic roadmap signal, so the LLM judge
    // decides and the default turn budget bounds the run.
    GoalService.set(input.sessionID, `Autopilot run complete: ${scope}.`, maxTurns ?? DEFAULT_MAX_TURNS, true, false)
    return { kind: "run", arguments: scope }
  }

  /**
   * Roadmap isolation flags. `--isolate` is the default and exists so a run can
   * be explicit; `--no-isolate` works in the human's tree; `--parallel N`
   * permits N independent items at once (clamped to 8). Anything else is left
   * in `words` for the turn-budget parser.
   */
  function parseRoadmapOptions(argv: string[]): { isolate?: boolean; parallel?: number; words: string[] } {
    let isolate: boolean | undefined
    let parallel: number | undefined
    const words: string[] = []
    for (let i = 0; i < argv.length; i++) {
      const token = argv[i]
      if (token === "--isolate") {
        isolate = true
        continue
      }
      if (token === "--no-isolate") {
        isolate = false
        continue
      }
      if (token === "--parallel" || token.startsWith("--parallel=")) {
        const inline = token.includes("=") ? token.slice(token.indexOf("=") + 1) : undefined
        const value = inline ?? argv[i + 1]
        if (inline === undefined) i++
        const parsed = Number(value)
        // Any finite value is explicit user intent: clamp it instead of
        // silently falling back to the new default. 0 or negative floors to
        // sequential, matching roadmapParallel(); > max clamps to the cap.
        if (Number.isFinite(parsed)) {
          parallel = Math.max(1, Math.min(Math.floor(parsed), ROADMAP_PARALLEL_MAX))
        }
        continue
      }
      words.push(token)
    }
    return { isolate, parallel, words }
  }

  /**
   * Strip `--max-turns N` (or `--turns N`) out of an argument list, returning
   * the parsed budget and the remaining words. Shared by /goal and /autopilot.
   */
  function parseMaxTurns(argv: string[]): { maxTurns?: number; words: string[] } {
    let maxTurns: number | undefined
    const words: string[] = []
    for (let i = 0; i < argv.length; i++) {
      const token = argv[i]
      if (token === "--max-turns" || token === "--turns") {
        const parsed = Number(argv[i + 1])
        if (Number.isFinite(parsed) && parsed > 0) {
          maxTurns = Math.floor(parsed)
          i++
        }
        continue
      }
      words.push(token)
    }
    return { maxTurns, words }
  }
}
