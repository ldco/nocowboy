import { Effect } from "effect"
import * as Log from "@nocowboy/core/util/log"
import type { MessageV2 } from "./message-v2"
import { assistantText, handoffSourceOf } from "./handoff-chain-source"
import { chainAnchor, MAX_ROUTE_HOPS, newChainState, type HandoffChainDeps } from "./handoff-chain-state"
import { END, applyHub, applyPipeline, endWithoutHandoff, readStep } from "./handoff-chain-decide"
import { resolveHop, runHop } from "./handoff-chain-hop"
import { describeDroppedHandoff, guardHandoff, parseHandoffAny } from "./router"

const log = Log.create({ service: "handoff" })

/**
 * The hop budget cut the chain: the last routed turn still asked to hand off,
 * its directive was not consumed yet, and there is no iteration left to run it.
 * Say so instead of ending silently.
 */
const reportHopLimit = Effect.fnUntraced(function* (deps: HandoffChainDeps, state: ReturnType<typeof newChainState>) {
  const messages = yield* deps.history()
  const source = handoffSourceOf(messages, chainAnchor(state))
  if (!source) return
  const routeText = assistantText(source)
  const guard = guardHandoff({
    messageID: source.info.id,
    text: routeText,
    consumedMessageID: state.consumedMessageID,
    handedText: state.handedText,
  })
  const handoff = guard === "new" ? parseHandoffAny(routeText) : null
  if (!handoff) return
  const current = source.info.role === "assistant" ? source.info.agent : undefined
  log.info("handoff chain ended", { sessionID: deps.sessionID, hop: MAX_ROUTE_HOPS, sourceMessageID: source.info.id, target: handoff.target, verdict: "stop", stop: "hop-limit" })
  yield* deps.toast({
    ...describeDroppedHandoff({ reason: "hop-limit", currentAgent: current, target: handoff.target }),
    duration: 8000,
  })
})

/**
 * The routed chain of one prompt turn: read the last assistant message, let the
 * pipeline rules and the hub rules decide the next role, run it, repeat. Every
 * way it can stop — a dropped target, an echo, a turn that produced no work, a
 * user abort and the hop budget — is told to the user, never silent.
 */
export const handoffChain = Effect.fnUntraced(
  function* (deps: HandoffChainDeps) {
    const state = newChainState(deps.first)
    // A child (subagent) session never routes the user's session.
    if (deps.child) return state.result
    for (let hop = 0; hop < MAX_ROUTE_HOPS; hop++) {
      // Each stage returns the context, or END when the chain stops here and
      // has already reported why.
      const read = yield* readStep(deps, state, hop)
      if (read === END) break
      const piped = yield* applyPipeline(read)
      if (piped === END) break
      const hub = yield* applyHub(piped)
      if (hub === END) break
      if (!hub.handoff) {
        yield* endWithoutHandoff(hub)
        break
      }
      const plan = yield* resolveHop(hub, hub.handoff, hub.nudge)
      if (plan === END) break
      const ran = yield* runHop(hub, plan)
      if (ran === END) break
    }
    if (!state.stopped && state.routedHops === MAX_ROUTE_HOPS) yield* reportHopLimit(deps, state)
    return state.result
  },
  (effect) => effect,
)
