/**
 * Malformed tool-call recovery.
 *
 * Chinese model families (DeepSeek/Kimi/Qwen/GLM) periodically emit a tool call
 * that never becomes a usable `tool_calls` entry: the JSON arguments are cut
 * off, the call is printed as prose/XML, or the provider reports a `tool-calls`
 * finish reason while the stream carried no call at all. Before this module the
 * last two cases ended the turn silently.
 *
 * The contract is: every malformed tool call is either recovered (see
 * `provider/chinese-toolcall.ts` for the content fallback parser) or re-prompted
 * with a corrective user message. Only when the correction budget is exhausted
 * is the turn failed — and then with an explicit, logged reason. There is no
 * silent path.
 */
import type { MessageV2 } from "./message-v2"
import { MessageID, PartID, type SessionID } from "./schema"
import type { DevModeTurnSignals } from "@/nocowboy/session-metrics"
import {
  MalformedToolCallError,
  malformedToolCallData,
  type MalformedToolCall,
  type MalformedToolCallReason,
} from "./malformed-toolcall"

export { MalformedToolCallError, malformedToolCallData }
export type { MalformedToolCall, MalformedToolCallReason }

/** How many corrective re-prompts one malformed sequence may spend. */
export const MAX_MALFORMED_CORRECTIONS = 2

/**
 * Classifies a finished model step. Pure, so the processor and the offline
 * suite share exactly one definition of "malformed".
 *
 *   invalid-arguments — the stream started a call but its arguments failed to
 *                       parse (AI SDK `invalid: true`).
 *   unparsed-stream   — a tool-input stream started and never produced a call.
 *   empty-tool-calls  — the provider promised `tool-calls` but emitted none.
 */
export function classifyMalformedToolCall(input: {
  finish?: string
  signals: DevModeTurnSignals
  /** True once any fully parsed, valid tool call was observed in the message. */
  hasValidCall: boolean
}): MalformedToolCall | undefined {
  if (input.hasValidCall) return undefined
  const { signals } = input
  if (signals.calls > 0 && signals.invalidCalls === signals.calls) {
    return {
      reason: "invalid-arguments",
      detail: `${signals.invalidCalls} tool call(s) had unparseable arguments`,
    }
  }
  if (signals.starts > signals.calls) {
    return {
      reason: "unparsed-stream",
      detail: "tool input stream ended without a parseable tool call",
    }
  }
  if (input.finish === "tool-calls" && signals.calls === 0) {
    return {
      reason: "empty-tool-calls",
      detail:
        "provider reported finish reason tool-calls but emitted no tool call",
    }
  }
  return undefined
}

/**
 * The corrective re-prompt. Names the failure and restates the required wire
 * format, so a model that printed a call as prose has one unambiguous target.
 */
export function correctionPrompt(input: {
  malformed: MalformedToolCall
  attempt: number
  max: number
}) {
  const tool = input.malformed.tool
    ? ` for tool "${input.malformed.tool}"`
    : ""
  return [
    `Your previous response did not produce a usable tool call${tool}: ${input.malformed.detail}.`,
    "",
    "Return the tool call again in the correct format now:",
    "- use the native tool-calls channel, not prose, XML or a markdown code block;",
    "- use the tool name exactly as listed in the tool definitions;",
    "- pass a single JSON object that matches the tool's input schema.",
    "",
    `Correction ${input.attempt}/${input.max}. Do not repeat the malformed output.`,
  ].join("\n")
}

export function buildCorrection(input: {
  sessionID: SessionID
  malformed: MalformedToolCall
  attempt: number
  max?: number
  previous: Pick<MessageV2.User, "agent" | "model" | "tools">
  now?: number
}): { info: MessageV2.User; part: MessageV2.TextPart } {
  const now = input.now ?? Date.now()
  const info: MessageV2.User = {
    id: MessageID.ascending(),
    sessionID: input.sessionID,
    role: "user",
    time: { created: now },
    agent: input.previous.agent,
    model: input.previous.model,
    tools: input.previous.tools,
  }
  const part: MessageV2.TextPart = {
    id: PartID.ascending(),
    sessionID: input.sessionID,
    messageID: info.id,
    type: "text",
    text: correctionPrompt({
      malformed: input.malformed,
      attempt: input.attempt,
      max: input.max ?? MAX_MALFORMED_CORRECTIONS,
    }),
    synthetic: true,
    time: { start: now, end: now },
  }
  return { info, part }
}

/**
 * Per-session correction budget. A malformed step creates a new assistant
 * message, so a per-message counter would reset on every loop iteration; the
 * budget has to live above the message. Kept in memory like the prompt queue.
 */
const used = new Map<string, number>()

export function nextCorrection(sessionID: string): {
  attempt: number
  allowed: boolean
  max: number
} {
  const attempt = (used.get(sessionID) ?? 0) + 1
  used.set(sessionID, attempt)
  return {
    attempt,
    allowed: attempt <= MAX_MALFORMED_CORRECTIONS,
    max: MAX_MALFORMED_CORRECTIONS,
  }
}

/** A healthy step clears the budget so a later turn starts fresh. */
export function resetCorrections(sessionID: string) {
  used.delete(sessionID)
}

/** Test-only helper: no state may leak between test cases. */
export function _resetAllCorrections() {
  used.clear()
}

