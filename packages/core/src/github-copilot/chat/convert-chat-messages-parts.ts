import {
  type LanguageModelV3Prompt,
  type SharedV3ProviderOptions,
  UnsupportedFunctionalityError,
} from "@ai-sdk/provider"
import type { OpenAICompatibleChatPrompt } from "./openai-compatible-api-types"
import { convertToBase64 } from "@ai-sdk/provider-utils"

type PromptMessage = LanguageModelV3Prompt[number]
export type SystemPromptMessage = Extract<PromptMessage, { role: "system" }>
export type UserPromptMessage = Extract<PromptMessage, { role: "user" }>
export type AssistantPromptMessage = Extract<PromptMessage, { role: "assistant" }>
export type ToolPromptMessage = Extract<PromptMessage, { role: "tool" }>

function getOpenAIMetadata(message: { providerOptions?: SharedV3ProviderOptions }) {
  return message?.providerOptions?.copilot ?? {}
}

export function appendSystemMessage(messages: OpenAICompatibleChatPrompt, message: SystemPromptMessage) {
  messages.push({
    role: "system",
    content: message.content,
    ...getOpenAIMetadata(message),
  })
}

export function appendUserMessage(messages: OpenAICompatibleChatPrompt, message: UserPromptMessage) {
  const { content } = message
  if (content.length === 1 && content[0].type === "text") {
    messages.push({
      role: "user",
      content: content[0].text,
      ...getOpenAIMetadata(content[0]),
    })
    return
  }

  messages.push({
    role: "user",
    content: content.map((part) => {
      const partMetadata = getOpenAIMetadata(part)
      switch (part.type) {
        case "text": {
          return { type: "text", text: part.text, ...partMetadata }
        }
        case "file": {
          if (part.mediaType.startsWith("image/")) {
            const mediaType = part.mediaType === "image/*" ? "image/jpeg" : part.mediaType

            return {
              type: "image_url",
              image_url: {
                url:
                  part.data instanceof URL
                    ? part.data.toString()
                    : `data:${mediaType};base64,${convertToBase64(part.data)}`,
              },
              ...partMetadata,
            }
          } else {
            throw new UnsupportedFunctionalityError({
              functionality: `file part media type ${part.mediaType}`,
            })
          }
        }
      }
    }),
    ...getOpenAIMetadata(message),
  })
}

export function appendAssistantMessage(messages: OpenAICompatibleChatPrompt, message: AssistantPromptMessage) {
  let text = ""
  let reasoningText: string | undefined
  let reasoningOpaque: string | undefined
  const toolCalls: Array<{
    id: string
    type: "function"
    function: { name: string; arguments: string }
  }> = []

  for (const part of message.content) {
    const partMetadata = getOpenAIMetadata(part)
    // Check for reasoningOpaque on any part (may be attached to text/tool-call)
    const partOpaque = (part.providerOptions as { copilot?: { reasoningOpaque?: string } })?.copilot
      ?.reasoningOpaque
    if (partOpaque && !reasoningOpaque) {
      reasoningOpaque = partOpaque
    }

    switch (part.type) {
      case "text": {
        text += part.text
        break
      }
      case "reasoning": {
        if (part.text) reasoningText = part.text
        break
      }
      case "tool-call": {
        toolCalls.push({
          id: part.toolCallId,
          type: "function",
          function: {
            name: part.toolName,
            arguments: JSON.stringify(part.input),
          },
          ...partMetadata,
        })
        break
      }
    }
  }

  messages.push({
    role: "assistant",
    content: text || null,
    tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    reasoning_text: reasoningOpaque ? reasoningText : undefined,
    reasoning_opaque: reasoningOpaque,
    ...getOpenAIMetadata(message),
  })
}

export function appendToolMessage(messages: OpenAICompatibleChatPrompt, message: ToolPromptMessage) {
  for (const toolResponse of message.content) {
    if (toolResponse.type === "tool-approval-response") {
      continue
    }
    const output = toolResponse.output

    let contentValue: string
    switch (output.type) {
      case "text":
      case "error-text":
        contentValue = output.value
        break
      case "execution-denied":
        contentValue = output.reason ?? "Tool execution denied."
        break
      case "content":
      case "json":
      case "error-json":
        contentValue = JSON.stringify(output.value)
        break
    }

    const toolResponseMetadata = getOpenAIMetadata(toolResponse)
    messages.push({
      role: "tool",
      tool_call_id: toolResponse.toolCallId,
      content: contentValue,
      ...toolResponseMetadata,
    })
  }
}
