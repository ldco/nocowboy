import { type LanguageModelV3CallOptions, type SharedV3Warning, UnsupportedFunctionalityError } from "@ai-sdk/provider"
import { codeInterpreterArgsSchema } from "./tool/code-interpreter"
import { fileSearchArgsSchema } from "./tool/file-search"
import { webSearchArgsSchema } from "./tool/web-search"
import { webSearchPreviewArgsSchema } from "./tool/web-search-preview"
import { imageGenerationArgsSchema } from "./tool/image-generation"
import type { OpenAIResponsesTool } from "./openai-responses-api-types"

type ProviderTool = Extract<NonNullable<LanguageModelV3CallOptions["tools"]>[number], { type: "provider" }>
type ResponsesToolChoice = NonNullable<LanguageModelV3CallOptions["toolChoice"]>

export function prepareResponsesTools({
  tools,
  toolChoice,
  strictJsonSchema,
}: {
  tools: LanguageModelV3CallOptions["tools"]
  toolChoice?: LanguageModelV3CallOptions["toolChoice"]
  strictJsonSchema: boolean
}): {
  tools?: Array<OpenAIResponsesTool>
  toolChoice?:
    | "auto"
    | "none"
    | "required"
    | { type: "file_search" }
    | { type: "web_search_preview" }
    | { type: "web_search" }
    | { type: "function"; name: string }
    | { type: "code_interpreter" }
    | { type: "image_generation" }
  toolWarnings: SharedV3Warning[]
} {
  // when the tools array is empty, change it to undefined to prevent errors:
  tools = tools?.length ? tools : undefined

  const toolWarnings: SharedV3Warning[] = []

  if (tools == null) {
    return { tools: undefined, toolChoice: undefined, toolWarnings }
  }

  const openaiTools: Array<OpenAIResponsesTool> = []

  for (const tool of tools) {
    if (tool.type === "function") {
      openaiTools.push({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
        strict: strictJsonSchema,
      })
    } else if (tool.type === "provider") {
      const converted = convertProviderTool(tool)
      if (converted) openaiTools.push(converted)
    } else {
      toolWarnings.push({ type: "unsupported", feature: "tool type" })
    }
  }

  if (toolChoice == null) {
    return { tools: openaiTools, toolChoice: undefined, toolWarnings }
  }

  return { tools: openaiTools, toolChoice: resolveResponsesToolChoice(toolChoice), toolWarnings }
}

function convertProviderTool(tool: ProviderTool): OpenAIResponsesTool | undefined {
  switch (tool.id) {
    case "openai.file_search": {
      const args = fileSearchArgsSchema.parse(tool.args)

      return {
        type: "file_search",
        vector_store_ids: args.vectorStoreIds,
        max_num_results: args.maxNumResults,
        ranking_options: args.ranking
          ? {
              ranker: args.ranking.ranker,
              score_threshold: args.ranking.scoreThreshold,
            }
          : undefined,
        filters: args.filters,
      }
    }
    case "openai.local_shell":
      return { type: "local_shell" }
    case "openai.web_search_preview": {
      const args = webSearchPreviewArgsSchema.parse(tool.args)
      return {
        type: "web_search_preview",
        search_context_size: args.searchContextSize,
        user_location: args.userLocation,
      }
    }
    case "openai.web_search": {
      const args = webSearchArgsSchema.parse(tool.args)
      return {
        type: "web_search",
        filters: args.filters != null ? { allowed_domains: args.filters.allowedDomains } : undefined,
        search_context_size: args.searchContextSize,
        user_location: args.userLocation,
      }
    }
    case "openai.code_interpreter": {
      const args = codeInterpreterArgsSchema.parse(tool.args)
      return {
        type: "code_interpreter",
        container:
          args.container == null
            ? { type: "auto", file_ids: undefined }
            : typeof args.container === "string"
              ? args.container
              : { type: "auto", file_ids: args.container.fileIds },
      }
    }
    case "openai.image_generation": {
      const args = imageGenerationArgsSchema.parse(tool.args)
      return {
        type: "image_generation",
        background: args.background,
        input_fidelity: args.inputFidelity,
        input_image_mask: args.inputImageMask
          ? {
              file_id: args.inputImageMask.fileId,
              image_url: args.inputImageMask.imageUrl,
            }
          : undefined,
        model: args.model,
        moderation: args.moderation,
        partial_images: args.partialImages,
        quality: args.quality,
        output_compression: args.outputCompression,
        output_format: args.outputFormat,
        size: args.size,
      }
    }
  }
  return undefined
}

function resolveResponsesToolChoice(toolChoice: ResponsesToolChoice) {
  const type = toolChoice.type
  switch (type) {
    case "auto":
    case "none":
    case "required":
      return type
    case "tool":
      return toolChoice.toolName === "code_interpreter" ||
        toolChoice.toolName === "file_search" ||
        toolChoice.toolName === "image_generation" ||
        toolChoice.toolName === "web_search_preview" ||
        toolChoice.toolName === "web_search"
        ? {
            type: toolChoice.toolName as
              | "code_interpreter"
              | "file_search"
              | "image_generation"
              | "web_search_preview"
              | "web_search",
          }
        : { type: "function" as const, name: toolChoice.toolName }
    default: {
      const _exhaustiveCheck: never = type
      throw new UnsupportedFunctionalityError({
        functionality: `tool choice type: ${_exhaustiveCheck}`,
      })
    }
  }
}
