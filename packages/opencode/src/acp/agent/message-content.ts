import type { Role } from "@agentclientprotocol/sdk"
import { pathToFileURL } from "url"
import type { SessionMessageResponse } from "@nocowboy/sdk/v2"
import { log } from "./log"
import type { AgentState } from "./state"

type Message = SessionMessageResponse
type Part<T extends string> = Extract<Message["parts"][number], { type: T }>

/** Replay one text part as a user or agent message chunk. */
export async function sendTextPart(state: AgentState, message: Message, part: Part<"text">) {
  if (!part.text) return
  const audience: Role[] | undefined = part.synthetic ? ["assistant"] : part.ignored ? ["user"] : undefined
  await state.connection
    .sessionUpdate({
      sessionId: message.info.sessionID,
      update: {
        sessionUpdate: message.info.role === "user" ? "user_message_chunk" : "agent_message_chunk",
        messageId: message.info.id,
        content: {
          type: "text",
          text: part.text,
          ...(audience && { annotations: { audience } }),
        },
      },
    })
    .catch((err) => {
      log.error("failed to send text to ACP", { error: err })
    })
}

/** Replay one reasoning part as an agent thought chunk. */
export async function sendReasoningPart(state: AgentState, message: Message, part: Part<"reasoning">) {
  if (!part.text) return
  await state.connection
    .sessionUpdate({
      sessionId: message.info.sessionID,
      update: {
        sessionUpdate: "agent_thought_chunk",
        messageId: message.info.id,
        content: {
          type: "text",
          text: part.text,
        },
      },
    })
    .catch((err) => {
      log.error("failed to send reasoning to ACP", { error: err })
    })
}

/**
 * Replay one file attachment as the ACP block its URL scheme and MIME type
 * imply: `file://` is a resource link, a `data:` image is an image block, a
 * `data:` text type is decoded into a text resource, anything else stays a
 * base64 blob. Unsupported URLs are skipped.
 */
export async function sendFilePart(state: AgentState, message: Message, part: Part<"file">) {
  const url = part.url
  const filename = part.filename ?? "file"
  const mime = part.mime || "application/octet-stream"
  const chunk = message.info.role === "user" ? "user_message_chunk" : "agent_message_chunk"
  const sessionId = message.info.sessionID
  const messageId = message.info.id

  if (url.startsWith("file://")) {
    await state.connection
      .sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: chunk,
          messageId,
          content: { type: "resource_link", uri: url, name: filename, mimeType: mime },
        },
      })
      .catch((err) => {
        log.error("failed to send resource_link to ACP", { error: err })
      })
    return
  }

  if (!url.startsWith("data:")) return

  const base64Match = url.match(/^data:([^;]+);base64,(.*)$/)
  const effectiveMime = base64Match?.[1] || mime
  const base64Data = base64Match?.[2] ?? ""

  if (effectiveMime.startsWith("image/")) {
    await state.connection
      .sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: chunk,
          messageId,
          content: {
            type: "image",
            mimeType: effectiveMime,
            data: base64Data,
            uri: pathToFileURL(filename).href,
          },
        },
      })
      .catch((err) => {
        log.error("failed to send image to ACP", { error: err })
      })
    return
  }

  const isText = effectiveMime.startsWith("text/") || effectiveMime === "application/json"
  const fileUri = pathToFileURL(filename).href
  const resource = isText
    ? {
        uri: fileUri,
        mimeType: effectiveMime,
        text: Buffer.from(base64Data, "base64").toString("utf-8"),
      }
    : { uri: fileUri, mimeType: effectiveMime, blob: base64Data }

  await state.connection
    .sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: chunk,
        messageId,
        content: { type: "resource", resource },
      },
    })
    .catch((err) => {
      log.error("failed to send resource to ACP", { error: err })
    })
}
