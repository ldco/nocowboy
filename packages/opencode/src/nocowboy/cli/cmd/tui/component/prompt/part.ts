import { PartID } from "@/session/schema"
import type { PromptInfo } from "@/nocowboy/cli/cmd/tui/component/prompt/history"

type Item = PromptInfo["parts"][number]

export function strip(part: Item & { id: string; messageID: string; sessionID: string }): Item {
  const { id: _id, messageID: _messageID, sessionID: _sessionID, ...rest } = part
  return rest
}

export function assign(part: Item): Item & { id: PartID } {
  return {
    ...part,
    id: PartID.ascending(),
  }
}

/**
 * Human-readable reason for a failed prompt send.
 *
 * The server answers image-validation failures with an empty 400 body, so the
 * status alone is all the client gets. Without this mapping the TUI showed
 * nothing at all and the cleared prompt looked like a lost message.
 */
export function sendFailureMessage(input: {
  status?: number
  parts?: ReadonlyArray<{ type: string; mime?: string }>
}): string {
  const hasImage = input.parts?.some((part) => part.type === "file" && part.mime?.startsWith("image/")) ?? false
  const hasPdf = input.parts?.some((part) => part.type === "file" && part.mime === "application/pdf") ?? false
  if (input.status === 400) {
    if (hasImage) return "Image attachment rejected: the file is corrupt or exceeds the server's attachment limit."
    if (hasPdf) return "PDF attachment rejected: the file is corrupt or exceeds the server's attachment limit."
    return "The server rejected this prompt (HTTP 400)."
  }
  if (input.status) return `Sending the prompt failed (HTTP ${input.status}).`
  return "Sending the prompt failed: no response from the server."
}
