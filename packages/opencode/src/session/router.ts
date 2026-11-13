
/**
 * Auto-router: intercepts handoff directives in assistant output and delegates
 * to the appropriate agent.
 *
 * The internal representation is now a typed `Handoff
 * { target, reason, context, artifacts }`. The legacy textual `#route:`
 * directive is kept as a compatibility adapter (`parseRoute` + `routeToHandoff`)
 * and `parseHandoffAny` prefers a structured `handoff` block when present.
 */

export interface RouteDirective {
  agent: string
  description: string
  prompt: string
}

/**
 * The agent token of a directive. Models routinely write `#route: worker: do
 * it`, so a trailing colon is part of the syntax, not part of the agent name —
 * otherwise the lookup fails and the handoff is silently dropped.
 */
function agentName(token: string): string {
  return token.trim().replace(/:+$/, "").trim()
}

/** Markdown markers a model wraps a control line in: `#route: x`, **#route: x**. */
const WRAP_MARKERS = ["`", "*", "_"] as const

/** Longest-first so `**` wins over a lone `*`. */
const OPEN_MARKERS = ["```", "**", "__", "`", "*", "_"] as const

/** Punctuation a model puts between an inline directive and its explanation. */
const TAIL_SEPARATORS = /^[\s:—–\-,.;]+/

/**
 * Unwrap one line from a symmetric markdown emphasis or inline-code marker.
 *
 * Models style control lines: a reviewer wrote `` `#route: auto ...` `` and the
 * literal backtick defeated the parser, so the session stayed on the reviewer
 * instead of returning to auto (2026-11-12). Only a symmetric wrapper is
 * removed and only whole-marker pairs match, so ordinary prose is untouched.
 * Fenced blocks are handled separately: a directive shown there is an example.
 */
export function unwrapControlLine(line: string): string {
  let text = line.trim()
  for (;;) {
    const marker = WRAP_MARKERS.find(
      (candidate) => text.length >= candidate.length * 2 && text.startsWith(candidate) && text.endsWith(candidate),
    )
    if (!marker) break
    text = text.slice(marker.length, -marker.length).trim()
  }

  // Inline control line with trailing prose: "`#route: worker` — do it".
  // The symmetric loop above only matches a line that ENDS with the marker, so
  // a styled directive followed by an explanation stayed invisible and the
  // chain silently stopped (2026-11-12, third occurrence in one session). The
  // wrapped `#route:` prefix is still the control line; the explanation after
  // the closing marker becomes its description.
  for (const marker of OPEN_MARKERS) {
    if (!text.startsWith(marker)) continue
    const inner = text.slice(marker.length)
    if (!inner.startsWith("#route:")) continue
    const close = inner.indexOf(marker)
    if (close === -1) return text
    const header = inner.slice(0, close).trim()
    const tail = inner.slice(close + marker.length).trim().replace(TAIL_SEPARATORS, "")
    return tail ? `${header} ${tail}` : header
  }
  return text
}

/**
 * Indices of lines inside a fenced code block. A `#route:` line shown inside a
 * fence is documentation, not a handoff — removing or executing it would make
 * an example act as a real directive.
 */
export function fencedLineIndices(lines: readonly string[]): Set<number> {
  const fenced = new Set<number>()
  let marker: string | undefined
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i] ?? "")?.[1]
    if (marker === undefined) {
      if (fence) {
        marker = fence
        fenced.add(i)
      }
      continue
    }
    fenced.add(i)
    if (fence && fence[0] === marker[0] && fence.length >= marker.length) marker = undefined
  }
  return fenced
}

/**
 * Parse a #route: directive from assistant text.
 *
 * Format:
 *   #route: <agent> <short description>
 *   <detailed prompt body>
 *
 * The line may be wrapped in markdown emphasis or inline code, and a directive
 * inside a fenced code block is an example, not a handoff.
 * Returns null if no route directive is found.
 */
/**
 * Locate the first `#route:` control line, using the line rules every caller
 * must share: markdown emphasis/inline-code is unwrapped, a directive inside a
 * fenced block is an example, not a handoff.
 *
 * The raw header is returned even when its target is invalid: "the assistant
 * tried to route" and "the assistant routed somewhere valid" are different
 * facts, and the chain has to tell them apart.
 */
function routeHeaderLine(text: string): { index: number; header: string; lines: string[] } | null {
  const lines = text.split("\n")
  const fenced = fencedLineIndices(lines)
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue
    const header = unwrapControlLine(lines[i] ?? "")
    if (header.startsWith("#route:")) return { index: i, header, lines }
  }
  return null
}

/** Whether the assistant WROTE a `#route:` line, valid target or not. */
export function hasRouteAttempt(text: string): boolean {
  return routeHeaderLine(text) !== null
}

export function parseRoute(text: string): RouteDirective | null {
  const found = routeHeaderLine(text)
  if (!found) return null
  const { index: routeIdx, header, lines } = found

  const rest = header.slice("#route:".length).trim()
  const spaceIdx = rest.indexOf(" ")
  if (spaceIdx === -1) {
    // Single line: "#route: agent" (use description as prompt)
    const agent = agentName(rest)
    if (!agent) return null
    return { agent, description: "", prompt: `Route to ${agent}.` }
  }

  const agent = agentName(rest.slice(0, spaceIdx))
  if (!agent) return null
  const description = rest.slice(spaceIdx + 1)
  const prompt = lines.slice(routeIdx + 1).join("\n").trim()

  // If no body lines, use the description itself as the prompt
  if (!prompt) {
    return { agent, description: description || "", prompt: description || `Route to ${agent}.` }
  }

  return { agent, description, prompt }
}

/**
 * Whether the text carries a directive at all. It uses the same line rules as
 * `parseRoute` (markdown wrapper, fenced blocks) so the cheap check can never
 * disagree with the handoff that actually runs.
 */
export function hasRouteDirective(text: string): boolean {
  return parseRoute(text) !== null
}

/**
 * `#route: none` — the hub closing the chain deliberately.
 *
 * Without it the hub could only finish by writing prose, which is
 * indistinguishable from forgetting to route. The explicit close is what makes
 * the nudge in {@link hubChainAction} safe: the hub has a way to say "done".
 */
export function isTerminalRoute(target: string | undefined): boolean {
  return (target ?? "").trim().toLowerCase() === "none"
}

/**
 * What the chain does when no next role was handed over.
 *
 * The hub is the only router, so its prose ending is legitimate — but it is
 * also exactly what a forgotten directive looks like. One misstep used to stop
 * the whole pipeline (four sessions on 2026-11-12); the fix is one bounded
 * nudge: re-enter the hub once with an explicit instruction, and stop loudly if
 * it ends without a directive again. `skip` is the hub closing a chain that
 * never hopped (nothing to nudge, nothing to report).
 */
export function hubChainAction(input: { hubEnded: boolean; hop: number; nudged: boolean }):
  | "nudge"
  | "stop"
  | "skip" {
  if (!input.hubEnded) return "stop"
  if (input.hop === 0) return "skip"
  // The hub is the only router, so its prose is either a deliberate finish or
  // a forgotten directive — they look identical. One nudge covers the second
  // case; if the hub still ends on prose, that is its final answer, not a
  // broken handoff. Stop painting a completed run as an error.
  return input.nudged ? "skip" : "nudge"
}

const HANDOFF_BLOCK = /```handoff\s*\n([\s\S]*?)```/
const HANDOFF_BLOCK_GLOBAL = /```handoff\s*\n[\s\S]*?```/g
const HANDOFF_INLINE = /#handoff:\s*(\{[\s\S]*?\})\s*$/m

/**
 * Remove every handoff directive from assistant text: the legacy `#route:`
 * line, the inline `#handoff: {...}` and the fenced ```handoff block. The
 * remaining body is the part a routed turn may legitimately read as context.
 *
 * The directive is a control line, not content: a target agent that receives
 * it as history can copy it verbatim, and the copy is then re-parsed as a new
 * handoff (the production echo bug). Stripping it here is the root fix.
 */
export function stripRouteDirective(text: string): string {
  const withoutHandoff = text
    .replace(HANDOFF_BLOCK_GLOBAL, "")
    .replace(/^[ \t]*#handoff:\s*\{[\s\S]*?\}[ \t]*$/gm, "")
  const lines = withoutHandoff.split("\n")
  const fenced = fencedLineIndices(lines)
  return lines
    .filter((line, i) => fenced.has(i) || !unwrapControlLine(line).startsWith("#route:"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/**
 * True when `received` is the handoff source repeated back instead of acted
 * on. The directive line is ignored, so a copy with or without the `#route:`
 * prefix still counts as an echo; whitespace never turns an echo into work.
 */
export function isRouteEcho(received: string, source: string): boolean {
  // A body repeated under a DIFFERENT target is a real handoff, not an echo:
  // only the same assignment copied back ends the chain.
  const got = parseHandoffAny(received)
  const sent = parseHandoffAny(source)
  if (got && sent && got.target !== sent.target) return false
  const body = stripRouteDirective(source)
  if (body.length > 0) return stripRouteDirective(received) === body
  // A directive with no body: only an identical raw line is an echo.
  const collapse = (value: string) => value.replace(/\s+/g, " ").trim()
  const raw = collapse(source)
  return raw.length > 0 && collapse(received) === raw
}

/**
 * The routed turn's assignment, rendered for delivery as a synthetic USER
 * message.
 *
 * A handoff used to be appended to the system prompt as a `<routed_task>`
 * block while the request still ended with the previous agent's assistant
 * text. A model continues an assistant message instead of answering it, so it
 * reproduced the task verbatim (production echo: 166 output tokens, zero tool
 * calls); the copy was then re-parsed as a fresh directive and dropped as a
 * self-route. A user turn is answered, not continued.
 */
export function renderRoutedTask(task: string): string {
  return [
    "<routed_task>",
    "The previous agent handed this turn to you. Execute the task below now as your own assignment.",
    "Do not restate, quote or repeat the previous agent's message: it is context, not your answer.",
    "Start with a tool call when the task needs one.",
    "Do not emit a `#route:` line unless you hand the turn to a DIFFERENT role; routing to yourself ends the chain.",
    "",
    task,
    "</routed_task>",
  ].join("\n")
}

/** Why a finished message may not drive another hop. */
type HandoffGuard = "new" | "consumed" | "echo"

/**
 * Decide whether a finished assistant message may drive another hop. The
 * guard is by IDENTITY first (a message already consumed as a handoff source
 * is never consumed twice, which is what makes an echo loop impossible) and
 * by text second (a verbatim echo ends the chain gracefully).
 */
export function guardHandoff(input: {
  messageID: string
  text: string
  consumedMessageID?: string | undefined
  handedText?: string | undefined
}): HandoffGuard {
  if (input.consumedMessageID !== undefined && !isStrictlyNewer(input.messageID, input.consumedMessageID)) {
    return "consumed"
  }
  if (input.handedText !== undefined && isRouteEcho(input.text, input.handedText)) return "echo"
  return "new"
}

/**
 * Whether a routed turn actually ran as its target: a NEW assistant message
 * with parts recorded under that agent. Without this check a cosmetic agent
 * switch (the loop returned the previous message) looks like a completed hop.
 */
export function routedTurnRan(input: {
  sourceMessageID: string
  targetAgent: string
  messageID: string
  role: string
  agent?: string | undefined
  parts: number
}): boolean {
  return (
    input.messageID !== input.sourceMessageID &&
    input.role === "assistant" &&
    input.agent === input.targetAgent &&
    input.parts > 0
  )
}

/** Ascending message ids are ULIDs: same length, lexicographic order = time. */
function isStrictlyNewer(candidate: string, consumed: string): boolean {
  if (candidate.length === consumed.length && candidate.startsWith("msg_") && consumed.startsWith("msg_")) {
    return candidate > consumed
  }
  return candidate !== consumed
}

// ---------------------------------------------------------------------------
// Structured handoff
// ---------------------------------------------------------------------------

/** The internal handoff: a typed replacement for the textual `#route:` directive. */
export interface Handoff {
  /** The agent to hand off to. */
  target: string
  /** Why the handoff is happening. */
  reason: string
  /** The context/prompt passed to the next agent. */
  context: string
  /** Files/artifacts the next agent should look at. */
  artifacts: string[]
}

/** Coerce an unknown value into a Handoff, or null when it is not one. */
export function normalizeHandoff(value: unknown): Handoff | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  if (typeof v.target !== "string" || v.target.trim().length === 0) return null
  const artifacts = Array.isArray(v.artifacts)
    ? v.artifacts.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
    : []
  return {
    target: v.target.trim(),
    reason: typeof v.reason === "string" ? v.reason : "",
    context: typeof v.context === "string" ? v.context : "",
    artifacts,
  }
}

/**
 * Parse a structured handoff from assistant text — a ```handoff fenced JSON
 * block or an inline `#handoff: { … }`. Returns null when absent or malformed;
 * it never throws.
 */
export function parseHandoff(text: string): Handoff | null {
  const block = HANDOFF_BLOCK.exec(text)
  const inline = block ? undefined : HANDOFF_INLINE.exec(text)
  const json = block?.[1] ?? inline?.[1]
  if (!json) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  return normalizeHandoff(parsed)
}

/** Compatibility adapter: map a legacy `#route:` directive to a Handoff. */
export function routeToHandoff(route: RouteDirective): Handoff {
  return { target: route.agent, reason: route.description, context: route.prompt, artifacts: [] }
}

/**
 * The one entry point the session loop uses: a structured handoff if present,
 * else the legacy `#route:` directive adapted to a Handoff, else null.
 */
export function parseHandoffAny(text: string): Handoff | null {
  const structured = parseHandoff(text)
  if (structured) return structured
  const route = parseRoute(text)
  return route ? routeToHandoff(route) : null
}

/** Render a handoff as the canonical structured block (inverse of parseHandoff). */
export function renderHandoff(handoff: Handoff): string {
  return ["```handoff", JSON.stringify(handoff, null, 2), "```"].join("\n")
}

// ---------------------------------------------------------------------------
// Handoff target classification
// ---------------------------------------------------------------------------

/**
 * Why a `#route:` directive was not executed. Every one of these used to be a
 * silent `break` in the session loop: the user saw the turn end with no sign
 * that the handoff had been discarded.
 */
export type RouteDropReason = "self" | "subagent" | "hidden" | "unknown"

/** The outcome of resolving a handoff target: either a real switch or a drop. */
export type RouteVerdict =
  | { action: "hop"; agent: string }
  | { action: "drop"; reason: RouteDropReason }

/** The subset of an agent definition that decides whether it may take over. */
export interface HandoffTargetResolution {
  name: string
  mode?: string
  hidden?: boolean
}

/**
 * Decide what a `#route:` directive does. A handoff only switches the session
 * to a different user-facing agent; everything else is dropped with a reason,
 * never silently. `currentAgent` is the agent that just finished, under its
 * canonical name (a message may record `build` as `worker`).
 */
export function classifyHandoffTarget(input: {
  target: string
  currentAgent: string | undefined
  resolved: HandoffTargetResolution | undefined
}): RouteVerdict {
  const { currentAgent, resolved } = input
  if (!resolved) return { action: "drop", reason: "unknown" }
  if (resolved.mode === "subagent") return { action: "drop", reason: "subagent" }
  if (resolved.hidden) return { action: "drop", reason: "hidden" }
  if (currentAgent && resolved.name === currentAgent) return { action: "drop", reason: "self" }
  return { action: "hop", agent: resolved.name }
}

/** Every way a hop chain can end without a further handoff. */
export type HandoffStopReason =
  | RouteDropReason
  | "hop-limit"
  | "loop"
  | "echo"
  | "no-work"
  /** A routed agent finished without a handoff; the chain stops visibly. */
  | "no-directive"
  /**
   * The hub ended the chain on purpose. This is the normal end of a run, not a
   * failure: `auto` is the only router, so a hub turn with no next role is how
   * every completed chain finishes.
   */
  | "completed"
  /** The user aborted the session while the hop was queued or running. */
  | "cancelled"
  /** The hop was interrupted by something other than a user abort; it is re-queued. */
  | "preempted"

/**
 * How a routed turn ended.
 *
 * A hop that produced nothing is not always a failure: when something
 * interrupted the run without the user cancelling the session, the routed task
 * never got its turn and the chain puts it back instead of reporting a handoff
 * that silently did nothing. A user abort is explicit — the hop stops, and the
 * user is told it was cancelled rather than re-queued behind their back.
 */
type HopSettlement =
  | { action: "ran" }
  | { action: "retry" }
  | { action: "stop"; reason: "cancelled" | "no-work" }

export function settleHop(input: {
  /** The target produced a new assistant message with content. */
  produced: boolean
  /** The prompt queue was cancelled (user abort) after the hop started. */
  cancelled: boolean
  /** This hop has already been retried once. */
  retried: boolean
}): HopSettlement {
  if (input.produced) return { action: "ran" }
  if (input.cancelled) return { action: "stop", reason: "cancelled" }
  if (!input.retried) return { action: "retry" }
  return { action: "stop", reason: "no-work" }
}

/**
 * The next stage a role hands to when it ends without a directive.
 *
 * The pipeline no longer routes through `auto` between stages (ADR-022):
 * architect → planner → worker → reviewer → auto. The default always lands in a
 * spec or a verifier, never in a worker starting fresh work, so a forgotten
 * `#route` costs one bounded review instead of lost or wrong work.
 */
export function pipelineDefault(role: string | undefined): string | undefined {
  switch (role) {
    case "architect":
      return "planner"
    case "planner":
      return "worker"
    case "worker":
      return "reviewer"
    case "reviewer":
      return "auto"
    default:
      return undefined
  }
}

/**
 * Explicit transitions a pipeline role may take instead of its default.
 * `auto` is the escalation target; `none` is handled before this table.
 * A role absent from the table (a companion, an internal agent) is not a
 * pipeline stage and keeps the legacy behaviour.
 */
const PIPELINE_OVERRIDES: Readonly<Record<string, readonly string[]>> = {
  architect: ["planner", "worker", "auto"],
  planner: ["worker", "architect", "auto"],
  worker: ["reviewer", "architect", "planner", "auto"],
  reviewer: ["auto", "worker"],
}

/** Whether `to` is a legal next stage for `from`. */
export function classifyPipelineTransition(input: { from: string; to: string }): "hop" | "illegal" {
  const allowed = PIPELINE_OVERRIDES[input.from]
  if (!allowed) return "hop"
  return allowed.includes(input.to) ? "hop" : "illegal"
}

/**
 * The loop guard the hub used to be.
 *
 * Removing `auto` from the middle removes the owner that stopped a role cycle,
 * so the bound has to be data. Two shapes are caught: the same ordered pair
 * three times in a row (only reachable if a future matrix allows a self-route)
 * and a two-role ping-pong (`worker→reviewer→worker→reviewer`). A legitimate
 * REJECT cycle is one or two pairs; the fourth is thrash.
 */
export function routeLoop(history: readonly string[]): boolean {
  if (history.length >= 3) {
    const last = history[history.length - 1]
    if (history.slice(-3).every((pair) => pair === last)) return true
  }
  if (history.length >= 4) {
    const tail = history.slice(-4)
    if (tail[0] === tail[2] && tail[1] === tail[3] && tail[0] !== tail[1]) return true
  }
  return false
}

/**
 * Whether a finished turn is the hub deliberately ending the chain.
 *
 * `auto` is the only router, so its turn ending on prose is how a completed
 * chain finishes — not a broken handoff. The exception is a route the hub
 * actually wrote but that failed to parse: that is a real defect and must keep
 * the loud "Handoff stopped" stop.
 */
/**
 * The raw line a model meant as a directive, when parsing failed.
 *
 * Only the first non-fenced line that mentions a directive is reported: the
 * point is to show the user the exact shape that was not understood, not to
 * dump the whole message.
 */
export function routeCandidateLine(text: string): string | undefined {
  const lines = text.split("\n")
  const fenced = fencedLineIndices(lines)
  for (let i = 0; i < lines.length; i += 1) {
    if (fenced.has(i)) continue
    const line = (lines[i] ?? "").trim()
    if (line.includes("#route:")) return line.length > 160 ? `${line.slice(0, 157)}...` : line
  }
  return undefined
}

export function hubEndedChain(input: { role?: string; wroteRoute: boolean }): boolean {
  return input.role === "auto" && !input.wroteRoute
}

/**
 * The next chain action when a hop ended on prose without a directive.
 *
 * A chain that already hopped must never end silently: losing the work is more
 * expensive than one extra hub turn. So a hopped turn that SPOKE (produced
 * text) without writing a directive gets the one nudge even when the finished
 * role cannot be attributed to the hub — which is exactly what happened on
 * 2026-11-13: reviewer→auto, the auto closing prose carried no `#route`, the
 * directive scan resolved an older role's message, `hubEndedChain` said "not
 * the hub", and `hop=4 stop=no-directive` ended the chain with nothing routed.
 *
 * Existing behaviour is preserved everywhere else: an unparsable directive is
 * still a loud stop, a silent (textless) turn is a dead provider rather than a
 * forgotten route, and the nudge stays bounded to one per prompt turn.
 */
export function hubActionAfterHop(input: {
  hop: number
  nudged: boolean
  wroteRoute: boolean
  spoke: boolean
  hubEnded: boolean
}): "nudge" | "stop" | "skip" {
  if (input.hop > 0 && !input.nudged && !input.wroteRoute && input.spoke) return "nudge"
  return hubChainAction(input)
}

/**
 * The role that just finished a hop.
 *
 * The last hop's target is the authority. `handoffSourceOf` scans the turn for
 * the message that CARRIES a directive, so after a hop into `auto` (whose
 * closing prose has none) it can resolve to an older role's message. Reading
 * that message's agent as "the role that finished" made the hub look like a
 * role that owed a `#route`, `hubEndedChain` returned false, and the chain
 * stopped silently right after reviewer→auto instead of nudging the hub
 * (2026-11-13: hop=4 `stop=no-directive`, no `handoff chain nudged` line).
 */
export function finishedRole(input: {
  /** The agent the previous hop handed the turn to. */
  routedAgent?: string
  /** The agent recorded on the message the directive scan resolved to. */
  messageAgent?: string
  /** The prompt's current agent, when the message has no agent. */
  current?: string
}): string | undefined {
  return input.routedAgent ?? input.messageAgent ?? input.current
}

/** The user-facing explanation of a stopped handoff. Besides the dropped
 * targets, this covers the other silent exits: a chain longer than the hop
 * budget (`hop-limit`), a routed agent that echoed its assignment (`echo`) and
 * one that produced no message at all (`no-work`).
 */
export function describeDroppedHandoff(input: {
  reason: HandoffStopReason
  currentAgent?: string
  target: string
}): { title: string; message: string; variant: "success" | "warning" | "error" } {
  const current = input.currentAgent ?? "an unknown agent"
  const title =
    input.reason === "echo" || input.reason === "no-work" || input.reason === "no-directive"
      ? "Handoff stopped"
      : "Handoff ignored"
  // A broken handoff is an error (red); an interrupted one is a warning
  // (yellow); a finished run is a success (green). The toast border colour is
  // the first signal the user gets, so it must never say "something went
  // wrong" about a run that ended correctly.
  const variant: "success" | "warning" | "error" =
    input.reason === "completed"
      ? "success"
      : input.reason === "cancelled" || input.reason === "preempted"
        ? "warning"
        : "error"
  switch (input.reason) {
    case "self":
      return {
        title,
        message: `Already running as "${current}". A #route to yourself is ignored — route to a different role: planner, worker, reviewer, or auto.`,
        variant,
      }
    case "unknown":
      return {
        title,
        message: `Unknown handoff target "${input.target}". Valid roles: planner, worker, reviewer, auto.`,
        variant,
      }
    case "subagent":
      return {
        title,
        message: `"${input.target}" is a subagent and cannot take over the session. Route to a user-facing agent.`,
        variant,
      }
    case "hidden":
      return {
        title,
        message: `"${input.target}" is a hidden internal agent and cannot take over the session.`,
        variant,
      }
    case "hop-limit":
      return {
        title,
        message: `Handoff chain reached the limit (8 hops) and stopped.`,
        variant,
      }
    case "loop":
      return {
        title: "Handoff loop",
        message: `The same two roles handed the work back and forth and made no progress. The chain stopped — review the findings instead of re-dispatching.`,
        variant,
      }
    case "echo":
      return {
        title,
        message: `The routed agent repeated the handoff instead of doing the work. The chain stopped — re-send the task or pick a stronger model.`,
        variant,
      }
    case "no-directive":
      return {
        title,
        message: `"${current}" finished without a #route. The chain stopped — reply "continue" to keep going, or press Tab to pick the next role.`,
        variant,
      }
    case "completed":
      return {
        title: "Run complete",
        message: `The hub finished the chain — no further role was routed.`,
        variant,
      }
    case "no-work":
      return {
        title,
        message: `The handoff to "${input.target}" produced no new assistant message. The chain stopped.`,
        variant,
      }
    case "cancelled":
      return {
        title: "Handoff cancelled",
        message: `The handoff to "${input.target}" was cancelled before it did the work. The routed task was not executed.`,
        variant,
      }
    case "preempted":
      return {
        title: "Handoff interrupted",
        message: `The handoff to "${input.target}" was interrupted before it did any work. Re-queuing it.`,
        variant,
      }
  }
}
