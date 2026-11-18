import type { MessageID } from "./schema"
import type { MessageV2 } from "./message-v2"
import { parseHandoffAny } from "./router"

/**
 * The text parts of one assistant message, joined the way the hop loop reads a
 * directive out of it.
 */
export function assistantText(msg: MessageV2.WithParts): string {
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
export function handoffSourceOf(msgs: MessageV2.WithParts[], anchor: MessageID): MessageV2.WithParts | undefined {
  const steps = msgs.filter((msg) => msg.info.role === "assistant" && msg.info.parentID === anchor)
  for (let i = steps.length - 1; i >= 0; i--) {
    if (parseHandoffAny(assistantText(steps[i]))) return steps[i]
  }
  return undefined
}
