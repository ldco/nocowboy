import { Effect } from "effect"
import * as Log from "@nocowboy/core/util/log"
import type { MessageV2 } from "./message-v2"
import { assistantText } from "./handoff-chain-source"
import { stopChain } from "./handoff-chain-state"
import { END, type StepContext, type StepResult } from "./handoff-chain-decide"
import { classifyHandoffTarget, describeDroppedHandoff, routedTurnRan, routeLoop, settleHop, type Handoff } from "./router"

const log = Log.create({ service: "handoff" })

/** A hop the classifier accepted: who runs next and what it is handed. */
export interface HopPlan {
  agent: string
  routedTask: string
}

/**
 * A routed turn has no user message of its own, so the handoff context must be
 * carried explicitly. Without it the target only sees the previous agent's text
 * as the last assistant message and can echo it instead of doing the task.
 */
export function handoffBody(handoff: Handoff, agent: string): string {
  return (
    [
      handoff.reason ? `Reason: ${handoff.reason}` : "",
      handoff.context,
      handoff.artifacts.length > 0 ? `Artifacts:\n${handoff.artifacts.map((a) => `- ${a}`).join("\n")}` : "",
    ]
      .filter((x) => x.trim().length > 0)
      .join("\n\n") || `Handoff to ${agent}: continue the task in the conversation above.`
  )
}

/**
 * Resolve the directive's target. Subagents, hidden agents and the role that
 * just finished are never valid hop targets, and a user abort that arrived
 * since the chain started stops it before any work runs behind their back.
 */
export const resolveHop = Effect.fnUntraced(function* (ctx: StepContext, handoff: Handoff, nudge: boolean) {
  const { deps, state, hop } = ctx
  const sourceMessageID = ctx.source.info.id
  const nextAgent = yield* deps.resolve(handoff.target)
  // A synthetic nudge goes back to the hub itself: the hub is the router, so
  // "auto -> auto" is the intent and must skip the self-route classifier.
  const verdict = nudge
    ? { action: "hop" as const, agent: handoff.target }
    : classifyHandoffTarget({ target: handoff.target, currentAgent: ctx.role, resolved: nextAgent })
  if (verdict.action === "drop") {
    log.info("handoff dropped", { sessionID: deps.sessionID, hop, sourceMessageID, target: handoff.target, verdict: `drop:${verdict.reason}`, stop: verdict.reason })
    yield* deps.toast({
      ...describeDroppedHandoff({ reason: verdict.reason, currentAgent: ctx.role, target: handoff.target }),
      duration: 8000,
    })
    state.stopped = true
    return END
  }
  if (deps.cancelled()) {
    log.info("handoff chain ended", { sessionID: deps.sessionID, hop, sourceMessageID, target: verdict.agent, verdict: "stop", stop: "cancelled" })
    yield* stopChain(deps, state, "cancelled", verdict.agent)
    state.stopped = true
    return END
  }
  log.info("handoff accepted", { sessionID: deps.sessionID, hop, sourceMessageID, target: verdict.agent, verdict: "accept" })
  // The message about to drive this hop is consumed exactly once, and its text
  // is remembered for echo detection.
  state.consumedMessageID = sourceMessageID
  state.handedText = ctx.routeText
  state.routedAgent = verdict.agent
  return { agent: verdict.agent, routedTask: handoffBody(handoff, verdict.agent) } satisfies HopPlan
})

/** A hop counts only when the routed turn actually ran as the target. */
function produced(plan: HopPlan, sourceMessageID: string) {
  return (message: MessageV2.WithParts) =>
    routedTurnRan({
      sourceMessageID,
      targetAgent: plan.agent,
      messageID: message.info.id,
      role: message.info.role,
      agent: message.info.role === "assistant" ? message.info.agent : undefined,
      parts: message.parts.length,
    }) &&
    message.info.role === "assistant" &&
    message.info.finish !== undefined &&
    message.info.error === undefined
}

/**
 * Run one routed turn and settle it: re-queue once when it was preempted (the
 * queue was NOT cancelled, so nothing was written and putting it back is safe),
 * stop visibly when it produced nothing or the user aborted.
 */
export const runHop = Effect.fnUntraced(
  function* (ctx: StepContext, plan: HopPlan) {
    const { deps, state, hop } = ctx
    const sourceMessageID = ctx.source.info.id
    const isProduced = produced(plan, sourceMessageID)
    let retried = false
    let next = yield* deps.run(plan.agent, plan.routedTask)
    let settlement = settleHop({ produced: isProduced(next), cancelled: deps.cancelled(), retried })
    if (settlement.action === "retry") {
      retried = true
      log.info("handoff preempted, re-queuing", { sessionID: deps.sessionID, hop, sourceMessageID, target: plan.agent, verdict: "retry", stop: "preempted" })
      yield* stopChain(deps, state, "preempted", plan.agent)
      next = yield* deps.run(plan.agent, plan.routedTask)
      settlement = settleHop({ produced: isProduced(next), cancelled: deps.cancelled(), retried })
    }
    state.result = next
    if (settlement.action === "stop") {
      log.info("handoff chain ended", { sessionID: deps.sessionID, hop, sourceMessageID, target: plan.agent, verdict: "stop", stop: settlement.reason })
      yield* stopChain(deps, state, settlement.reason, plan.agent)
      state.stopped = true
      return END
    }
    log.info("handoff ran", { sessionID: deps.sessionID, hop, sourceMessageID, target: plan.agent, messageID: next.info.id, verdict: "ran" })
    // A routed turn that made no tool call did no work. Say it in the log
    // instead of letting the chain look like a completed handoff.
    if (!next.parts.some((part) => part.type === "tool")) {
      log.error("routed turn produced no work", { sessionID: deps.sessionID, target: plan.agent, sourceMessageID, messageID: next.info.id, chars: assistantText(next).length })
    }
    state.hopped = true
    state.routedHops++
    state.pairHistory.push(`${ctx.role ?? "?"}->${plan.agent}`)
    if (routeLoop(state.pairHistory)) {
      log.info("handoff chain ended", { sessionID: deps.sessionID, hop, sourceMessageID, target: plan.agent, verdict: "stop", stop: "loop" })
      yield* stopChain(deps, state, "loop", plan.agent)
      state.stopped = true
      return END
    }
    return next
  },
  (effect) => effect,
)
