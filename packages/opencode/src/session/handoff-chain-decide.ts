import { Effect } from "effect"
import * as Log from "@nocowboy/core/util/log"
import type { MessageV2 } from "./message-v2"
import { assistantText, handoffSourceOf } from "./handoff-chain-source"
import { chainAnchor, stopChain, type ChainState, type HandoffChainDeps } from "./handoff-chain-state"
import {
  classifyPipelineTransition,
  directiveRecoveredFromFence,
  finishedRole,
  guardHandoff,
  hasRouteAttempt,
  hubActionAfterHop,
  hubEndedChain,
  isTerminalRoute,
  parseHandoffAny,
  pipelineDefault,
  type Handoff,
} from "./router"

const log = Log.create({ service: "handoff" })

/** One step of the chain, read from the message the directive lives in. */
export interface StepContext {
  deps: HandoffChainDeps
  state: ChainState
  hop: number
  source: MessageV2.WithParts
  routeText: string
  /** The agent that wrote the directive, under its canonical name. */
  current: string | undefined
  /** The role that just finished (see `finishedRole`). */
  role: string | undefined
  /** A turn whose provider failed is not a role that forgot its directive. */
  failed: boolean
  /** This message was already consumed as a handoff source. */
  consumed: boolean
  /** The directive was written by this turn, not consumed earlier. */
  wroteRoute: boolean
  /** Whether the text carries a `#route:` line at all (valid target or not). */
  wroteRouteLine: boolean
  handoff: Handoff | null
  /** The pending hop is the synthetic nudge back to the hub. */
  nudge: boolean
}

/** Signals that the step ends the chain here. */
export const END: unique symbol = Symbol("chain-end")
export type StepResult = StepContext | typeof END

/** Read the turn, decide whether it is an echo, and build the context. */
export const readStep = Effect.fnUntraced(
  function* (deps: HandoffChainDeps, state: ChainState, hop: number) {
    const messages = yield* deps.history()
    const source = handoffSourceOf(messages, chainAnchor(state)) ?? state.result
    const routeText = assistantText(source)
    const sourceMessageID = source.info.id
    const guard = guardHandoff({
      messageID: sourceMessageID,
      text: routeText,
      consumedMessageID: state.consumedMessageID,
      handedText: state.handedText,
    })
    if (guard === "echo") {
      // The routed agent repeated its assignment instead of doing it. End the
      // chain gracefully — never classify the echo as a self-route.
      const echoed = parseHandoffAny(state.handedText ?? routeText)
      log.info("handoff chain ended", { sessionID: deps.sessionID, hop, sourceMessageID, target: echoed?.target ?? "", verdict: "none", stop: "echo" })
      yield* stopChain(deps, state, "echo", echoed?.target ?? "")
      state.stopped = true
      return END
    }
    const current = source.info.role === "assistant" ? source.info.agent : undefined
    const handoff = guard === "consumed" ? null : parseHandoffAny(routeText)
    if (handoff && directiveRecoveredFromFence(routeText)) {
      const reason = "the directive opened the reply inside a code fence"
      log.warn("route.directive.fenced", { sessionID: deps.sessionID, hop, sourceMessageID, agent: handoff.target, reason })
      yield* deps.fenced(handoff.target, reason)
    }
    if (handoff && isTerminalRoute(handoff.target)) {
      log.info("handoff chain completed", { sessionID: deps.sessionID, hop, sourceMessageID, verdict: "none", stop: "completed" })
      if (hop > 0) yield* stopChain(deps, state, "completed", "")
      return END
    }
    const failed = [source, state.result].some(
      (msg) => msg.info.role === "assistant" && (msg.info.error !== undefined || (msg.info as { finish?: string }).finish === "error"),
    )
    const role = finishedRole({ routedAgent: state.routedAgent, messageAgent: source.info.role === "assistant" ? source.info.agent : undefined, current })
    return {
      deps,
      state,
      hop,
      source,
      routeText,
      current,
      role,
      failed,
      consumed: guard === "consumed",
      wroteRoute: guard === "consumed" ? false : hasRouteAttempt(routeText),
      wroteRouteLine: hasRouteAttempt(routeText),
      handoff,
      nudge: false,
    }
  },
  (effect) => effect,
)

/** Pipeline stages hand to the next stage directly (ADR-022): forgetting stops nothing. */
export const applyPipeline = Effect.fnUntraced(
  function* (ctx: StepContext) {
    const { deps, state, hop, handoff, role, failed, wroteRoute } = ctx
    const sourceMessageID = ctx.source.info.id
    if (failed || !role || role === "auto") return ctx
    if (handoff && classifyPipelineTransition({ from: role, to: handoff.target }) === "illegal") {
      log.info("handoff illegal transition ignored", { sessionID: deps.sessionID, hop, sourceMessageID, target: handoff.target, verdict: "drop:illegal" })
      yield* deps.toast({ title: "Handoff ignored", message: `"${role}" proposed ${handoff.target} — not a legal next stage. Advancing to the default.`, variant: "warning", duration: 6000 })
      ctx.handoff = null
    }
    if (!ctx.handoff && hop > 0 && !wroteRoute) {
      const next = pipelineDefault(role)
      if (next) {
        ctx.handoff = { target: next, reason: "pipeline default", context: "Continue the pipeline from the previous turn.", artifacts: [] }
        log.info("handoff defaulted to the next stage", { sessionID: deps.sessionID, hop, sourceMessageID, target: next, verdict: "accept" })
      }
    }
    // A non-pipeline role (a companion answer) ending in prose is a normal end.
    if (!ctx.handoff && !wroteRoute) {
      log.info("handoff chain completed", { sessionID: deps.sessionID, hop, sourceMessageID, verdict: "none", stop: "completed" })
      if (hop > 0) yield* stopChain(deps, state, "completed", "")
      return END
    }
    return ctx
  },
  (effect) => effect,
)

/** The hub's prose is either a deliberate finish or a forgotten directive. */
export const applyHub = Effect.fnUntraced(
  function* (ctx: StepContext) {
    const { deps, state, hop } = ctx
    const sourceMessageID = ctx.source.info.id
    const spoke = assistantText(ctx.source).trim().length > 0
    const hubEnded = hubEndedChain({ role: ctx.role, wroteRoute: ctx.wroteRouteLine })
    const hubAction = hubActionAfterHop({ hop, nudged: state.hubNudged, wroteRoute: ctx.wroteRouteLine, spoke, hubEnded })
    if (ctx.handoff) return ctx
    if (hubAction === "skip") {
      log.info("handoff chain completed", { sessionID: deps.sessionID, hop, sourceMessageID, verdict: "none", stop: "completed", role: ctx.role, hubEnded, action: hubAction })
      if (hop > 0) yield* stopChain(deps, state, "completed", "")
      return END
    }
    if (hubAction === "nudge") {
      state.hubNudged = true
      ctx.nudge = true
      log.info("handoff chain nudged", { sessionID: deps.sessionID, hop, sourceMessageID, verdict: "none", stop: "nudged", role: ctx.role, hubEnded, action: hubAction })
      ctx.handoff = {
        target: "auto",
        reason: "the hub ended the chain without a #route",
        context:
          "You ended the chain without a #route directive. Route the next role with `#route: <role>`, " +
          "or close the chain deliberately with `#route: none`. Nothing moves until you do.",
        artifacts: [],
      }
    }
    return ctx
  },
  (effect) => effect,
)

/** No role to hand to: the chain really ends here, and it says so. */
export function endWithoutHandoff(ctx: StepContext): Effect.Effect<void> {
  const { deps, state, hop } = ctx
  const stop: "consumed" | "no-directive" = hop > 0 || !ctx.consumed ? "no-directive" : "consumed"
  log.info("handoff chain ended", { sessionID: deps.sessionID, hop, sourceMessageID: ctx.source.info.id, verdict: "none", stop, role: ctx.role, hubEnded: hubEndedChain({ role: ctx.role, wroteRoute: ctx.wroteRouteLine }) })
  if (hop === 0) return Effect.void
  state.stopped = true
  return stopChain(deps, state, "no-directive", ctx.current ?? "")
}
