import { expect } from "bun:test"
import { MessageV2 } from "../../src/session/message-v2"

// nocowboy_change: every line of ASSISTANT history that reads as a handoff
// directive. A routed turn must see none of them as copyable history — the
// system prompts legitimately document the syntax, the conversation must not.
export function assistantDirectiveLines(messages: unknown): string[] {
  if (!Array.isArray(messages)) return []
  const found: string[] = []
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      for (const line of value.split("\n")) if (line.trimStart().startsWith("#route:")) found.push(line.trim())
      return
    }
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (value && typeof value === "object") Object.values(value).forEach(walk)
  }
  for (const message of messages) {
    if (!message || typeof message !== "object") continue
    if ((message as { role?: string }).role !== "assistant") continue
    walk(message)
  }
  return found
}

// nocowboy_change: read a captured LLM request the way the provider sees it.
// The system blocks travel as leading `role: "system"` messages, so the last
// message is the routed turn's assignment when a hop delivered one.
export type CapturedMessage = { role?: string; content?: unknown }

export function capturedRequest(body: Record<string, unknown> | undefined) {
  const messages = Array.isArray(body?.messages) ? (body.messages as CapturedMessage[]) : []
  return {
    messages,
    last: messages.at(-1),
    system: JSON.stringify(messages.filter((message) => message.role === "system")),
  }
}

export function toolPart(parts: MessageV2.Part[]) {
  return parts.find((part): part is MessageV2.ToolPart => part.type === "tool")
}

export type CompletedToolPart = MessageV2.ToolPart & { state: MessageV2.ToolStateCompleted }
export type ErrorToolPart = MessageV2.ToolPart & { state: MessageV2.ToolStateError }

export function completedTool(parts: MessageV2.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("completed")
  return part?.state.status === "completed" ? (part as CompletedToolPart) : undefined
}

export function errorTool(parts: MessageV2.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("error")
  return part?.state.status === "error" ? (part as ErrorToolPart) : undefined
}
