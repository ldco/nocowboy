import type { PromptRequest } from "@agentclientprotocol/sdk"
import { parseUri } from "./patch"

export type PromptPart =
  | { type: "text"; text: string; synthetic?: boolean; ignored?: boolean }
  | { type: "file"; url: string; filename: string; mime: string }

/** The prompt blocks an ACP client sent, in the shape the session prompt takes. */
export function toPromptParts(prompt: PromptRequest["prompt"]): PromptPart[] {
  return prompt.flatMap((part) => {
    switch (part.type) {
      case "text":
        return [textPart(part)]
      case "image":
        return imageParts(part)
      case "resource_link":
        return [resourceLinkPart(part)]
      case "resource":
        return resourceParts(part)
      default:
        return []
    }
  })
}

/** A text block; the client's audience annotation decides synthetic vs ignored. */
function textPart(part: Extract<PromptRequest["prompt"][number], { type: "text" }>): PromptPart {
  const audience = part.annotations?.audience
  const forAssistant = audience?.length === 1 && audience[0] === "assistant"
  const forUser = audience?.length === 1 && audience[0] === "user"
  return {
    type: "text",
    text: part.text,
    ...(forAssistant && { synthetic: true }),
    ...(forUser && { ignored: true }),
  }
}

/** Inline base64 data wins; otherwise an http URL is passed through as a file. */
function imageParts(part: Extract<PromptRequest["prompt"][number], { type: "image" }>): PromptPart[] {
  const parsed = parseUri(part.uri ?? "")
  const filename = parsed.type === "file" ? parsed.filename : "image"
  if (part.data) {
    return [{ type: "file", url: `data:${part.mimeType};base64,${part.data}`, filename, mime: part.mimeType }]
  }
  if (part.uri?.startsWith("http:")) {
    return [{ type: "file", url: part.uri, filename, mime: part.mimeType }]
  }
  return []
}

/** A linked resource: the link's name wins over the URI-derived filename. */
function resourceLinkPart(
  part: Extract<PromptRequest["prompt"][number], { type: "resource_link" }>,
): PromptPart {
  const parsed = parseUri(part.uri)
  if (part.name && parsed.type === "file") {
    parsed.filename = part.name
  }
  return parsed
}

/** A resource block: text inline, binary content as a data URL. */
function resourceParts(part: Extract<PromptRequest["prompt"][number], { type: "resource" }>): PromptPart[] {
  const resource = part.resource
  if ("text" in resource && resource.text) {
    return [{ type: "text", text: resource.text }]
  }
  if ("blob" in resource && resource.blob && resource.mimeType) {
    const parsed = parseUri(resource.uri ?? "")
    const filename = parsed.type === "file" ? parsed.filename : "file"
    return [
      { type: "file", url: `data:${resource.mimeType};base64,${resource.blob}`, filename, mime: resource.mimeType },
    ]
  }
  return []
}

/** A slash command typed as the whole text of the prompt. */
export function commandOf(parts: PromptPart[]): { name: string; args: string } | undefined {
  const text = parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("")
    .trim()

  if (!text.startsWith("/")) return

  const [name, ...rest] = text.slice(1).split(/\s+/)
  return { name, args: rest.join(" ").trim() }
}
