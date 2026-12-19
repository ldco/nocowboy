import type { LanguageModelV3Content } from "@ai-sdk/provider"
import { generateId } from "@ai-sdk/provider-utils"

export type ChatChoiceMessage = {
  content?: string | null
  reasoning_text?: string | null
  reasoning_opaque?: string | null
  tool_calls?: Array<{
    id?: string | null
    function: { name: string; arguments: string }
  }> | null
}

/** Builds the generated content array from an OpenAI-compatible chat choice. */
export function chatContentFromChoice(message: ChatChoiceMessage): LanguageModelV3Content[] {
  const content: LanguageModelV3Content[] = []
  const reasoningMetadata = message.reasoning_opaque
    ? { copilot: { reasoningOpaque: message.reasoning_opaque } }
    : undefined

  // text content:
  const text = message.content
  if (text != null && text.length > 0) {
    content.push({
      type: "text",
      text,
      providerMetadata: message.reasoning_opaque ? reasoningMetadata : undefined,
    })
  }

  // reasoning content (Copilot uses reasoning_text):
  const reasoning = message.reasoning_text
  if (reasoning != null && reasoning.length > 0) {
    content.push({
      type: "reasoning",
      text: reasoning,
      // Include reasoning_opaque for Copilot multi-turn reasoning
      providerMetadata: message.reasoning_opaque ? reasoningMetadata : undefined,
    })
  }

  // tool calls:
  if (message.tool_calls != null) {
    for (const toolCall of message.tool_calls) {
      content.push({
        type: "tool-call",
        toolCallId: toolCall.id ?? generateId(),
        toolName: toolCall.function.name,
        input: toolCall.function.arguments,
        providerMetadata: message.reasoning_opaque ? reasoningMetadata : undefined,
      })
    }
  }

  return content
}
