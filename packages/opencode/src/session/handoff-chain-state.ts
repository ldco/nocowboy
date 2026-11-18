import type { Effect } from "effect"
import type { Agent } from "@/agent/agent"
import type { MessageID } from "./schema"
import type { MessageV2 } from "./message-v2"
import { describeDroppedHandoff, type HandoffStopReason } from "./router"

/** Bound on a routed chain: a routing loop must never spin forever. */
export const MAX_ROUTE_HOPS = 8

/** One user-visible toast. The colour is owned by `describeDroppedHandoff`. */
export interface HandoffToast {
  title: string
  message: string
  variant: "success" | "warning" | "error"
  /** How long the toast stays on screen. */
  duration: number
}

/**
 * Everything the chain needs from the session kernel. The chain is a loop over
 * effects, so its whole outside world is injected: the kernel owns the model
 * turn, the agent registry and the queue; the chain owns the rules.
 */
export interface HandoffChainDeps {
  sessionID: string
  /** The first assistant message of the turn. */
  first: MessageV2.WithParts
  /** A child (subagent) session never routes the user's session. */
  child: boolean
  /** Run one routed turn as `agent`, with the handoff body as its assignment. */
  run: (agent: string, routedTask: string) => Effect.Effect<MessageV2.WithParts>
  /** Resolve an agent by name; `undefined` means the target does not exist. */
  resolve: (name: string) => Effect.Effect<Agent.Info | undefined>
  /** Assistant messages of the session, oldest first. */
  history: () => Effect.Effect<MessageV2.WithParts[]>
  /** A user abort bumped the queue generation after this chain started. */
  cancelled: () => boolean
  /** Show a toast; failures are ignored, a stopped chain is already bad enough. */
  toast: (toast: HandoffToast) => Effect.Effect<void>
  /** Report a directive recovered from a fence that opened the reply. */
  fenced: (agent: string, reason: string) => Effect.Effect<void>
}

/** Mutable state of one routed chain. */
export interface ChainState {
  result: MessageV2.WithParts
  /** Ordered `from->to` pairs: the loop guard's evidence. */
  pairHistory: string[]
  /** Messages already used as a handoff source — never consumed twice. */
  consumedMessageID?: string
  /** What the current target was handed, for verbatim-echo detection. */
  handedText?: string
  /** The role the chain last handed the turn to. */
  routedAgent?: string
  /** One bounded nudge per prompt turn. */
  hubNudged: boolean
  /** A hop ran, so the chain is no longer a plain single-turn answer. */
  hopped: boolean
  /** Routed turns that actually ran: the hop-budget evidence. */
  routedHops: number
  /** The chain already told the user why it stopped. */
  stopped: boolean
}

export function newChainState(first: MessageV2.WithParts): ChainState {
  return { result: first, pairHistory: [], hubNudged: false, hopped: false, routedHops: 0, stopped: false }
}

/**
 * The turn's anchor: every assistant step created for the prompt that started
 * this chain shares its `parentID`, so `anchor` separates the CURRENT turn from
 * older directives in the history.
 */
export function chainAnchor(state: ChainState): MessageID {
  return state.result.info.role === "assistant" ? state.result.info.parentID : state.result.info.id
}

/** One user-visible toast per stopped chain — the old loop stopped silently. */
export function stopChain(
  deps: HandoffChainDeps,
  state: ChainState,
  reason: HandoffStopReason,
  target: string,
): Effect.Effect<void> {
  return deps.toast({
    ...describeDroppedHandoff({
      reason,
      currentAgent: state.result.info.role === "assistant" ? state.result.info.agent : undefined,
      target,
    }),
    duration: 8000,
  })
}
