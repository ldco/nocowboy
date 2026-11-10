/**
 * Shallow projection of the compaction head.
 *
 * Compaction ran `structuredClone(selected.head)` before handing the messages to
 * `experimental.chat.messages.transform`. The clone duplicated the entire head —
 * every text part and every tool output — at the exact moment the process is
 * already near its memory ceiling, which is why compaction is the most likely
 * trigger of a harness-scope kill.
 *
 * The projection below severs every mutation path a plugin can take on the copy
 * (message object, part object, tool `state`, and the `input`/`metadata` records
 * inside it) while keeping the bodies — strings and attachment arrays — by
 * reference. Strings are immutable, so a plugin that rewrites `part.text` or
 * `state.output` writes the copy's property, never the session store's.
 *
 * The one path it does not sever is mutation *inside* a nested value
 * (`state.metadata[key].field = …`). That is deliberate: the alternative is a
 * deep clone of the head, which is the cost this module exists to remove. The
 * hook contract is "replace messages, do not mutate nested payloads", and this
 * file is the place to record that contract.
 */
import type { MessageV2 } from "./message-v2"

export function projectPart(part: MessageV2.Part): MessageV2.Part {
  if (part.type !== "tool") return { ...part }
  const state = { ...part.state } as unknown as Record<string, unknown>
  const input = state.input
  if (input && typeof input === "object" && !Array.isArray(input)) state.input = { ...(input as Record<string, unknown>) }
  const metadata = state.metadata
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    state.metadata = { ...(metadata as Record<string, unknown>) }
  }
  return { ...part, state } as unknown as MessageV2.Part
}

export function projectHead(head: readonly MessageV2.WithParts[]): MessageV2.WithParts[] {
  return head.map((message) => ({ info: { ...message.info }, parts: message.parts.map(projectPart) }))
}
