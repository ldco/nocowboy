import { type LanguageModelV3Prompt } from "@ai-sdk/provider"
import type { OpenAICompatibleChatPrompt } from "./openai-compatible-api-types"
import {
  appendAssistantMessage,
  appendSystemMessage,
  appendToolMessage,
  appendUserMessage,
} from "./convert-chat-messages-parts"

export function convertToOpenAICompatibleChatMessages(prompt: LanguageModelV3Prompt): OpenAICompatibleChatPrompt {
  const messages: OpenAICompatibleChatPrompt = []
  for (const message of prompt) {
    switch (message.role) {
      case "system": {
        appendSystemMessage(messages, message)
        break
      }
      case "user": {
        appendUserMessage(messages, message)
        break
      }
      case "assistant": {
        appendAssistantMessage(messages, message)
        break
      }
      case "tool": {
        appendToolMessage(messages, message)
        break
      }
      default: {
        const _exhaustiveCheck: never = message
        throw new Error(`Unsupported role: ${_exhaustiveCheck}`)
      }
    }
  }

  return messages
}
