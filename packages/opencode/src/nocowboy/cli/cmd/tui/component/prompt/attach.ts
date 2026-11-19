/**
 * Attachment intake: file paths and clipboard payloads become `file` parts.
 *
 * Moved verbatim from `prompt/index.tsx`; `pasteText` is injected because the
 * text-insertion path lives in `paste.ts`.
 */

import type { SetStoreFunction } from "solid-js/store"
import { produce } from "solid-js/store"
import type { TextareaRenderable } from "@opentui/core"
import path from "path"
import { Filesystem } from "@/util/filesystem"
import type { FilePart } from "@nocowboy/sdk/v2"
import { useKV } from "@tui/context/kv"
import { useSync } from "@tui/context/sync"
import { useToast } from "@tui/ui/toast"
import { useRenderer } from "@opentui/solid"
import {
  ATTACH_MAX_BYTES,
  classifyAttachment,
  formatBytes,
  isLargeText,
} from "@/nocowboy/cli/cmd/tui/component/prompt/format"
import type { PromptStoreState } from "@/nocowboy/cli/cmd/tui/component/prompt/store"
import type { PromptInfo } from "@tui/context/prompt"

export type PromptAttachContext = {
  input: () => TextareaRenderable
  parts: () => PromptInfo["parts"]
  setStore: SetStoreFunction<PromptStoreState>
  pasteStyleId: number
  promptPartTypeId: () => number
  toast: ReturnType<typeof useToast>
  kv: ReturnType<typeof useKV>
  sync: ReturnType<typeof useSync>
  renderer: ReturnType<typeof useRenderer>
  pasteText: (text: string, virtualText: string) => void
}

export function createPromptAttach(ctx: PromptAttachContext) {
  const { input, setStore, pasteStyleId } = ctx

  async function pasteAttachment(file: { filename?: string; filepath?: string; content: string; mime: string }) {
    const { input, setStore, pasteStyleId, promptPartTypeId } = ctx
    const el = input()
    const currentOffset = el.visualCursor.offset
    const extmarkStart = currentOffset
    const pdf = file.mime === "application/pdf"
    const count = ctx.parts().filter((x) => {
      if (x.type !== "file") return false
      if (pdf) return x.mime === "application/pdf"
      return x.mime.startsWith("image/")
    }).length
    const virtualText = pdf ? `[PDF ${count + 1}]` : `[Image ${count + 1}]`
    const extmarkEnd = extmarkStart + virtualText.length
    const textToInsert = virtualText + " "

    el.insertText(textToInsert)

    const extmarkId = el.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId: pasteStyleId,
      typeId: promptPartTypeId(),
    })

    const part: Omit<FilePart, "id" | "messageID" | "sessionID"> = {
      type: "file" as const,
      mime: file.mime,
      filename: file.filename,
      url: `data:${file.mime};base64,${file.content}`,
      source: {
        type: "file",
        path: file.filepath ?? file.filename ?? "",
        text: {
          start: extmarkStart,
          end: extmarkEnd,
          value: virtualText,
        },
      },
    }
    setStore(
      produce((draft) => {
        const partIndex = draft.prompt.parts.length
        draft.prompt.parts.push(part)
        draft.extmarkToPartIndex.set(extmarkId, partIndex)
      }),
    )
    return
  }

  async function attachPath(filepath: string) {
    const { input, toast, kv, sync, renderer } = ctx
    const el = input()
    const filename = path.basename(filepath)
    const mime = await Filesystem.mimeType(filepath).catch(() => undefined)
    const kind = classifyAttachment(mime)

    if (kind === "svg") {
      const content = await Filesystem.readText(filepath).catch(() => undefined)
      if (content) {
        ctx.pasteText(content, `[SVG: ${filename}]`)
        return
      }
    }

    if (kind === "media" && mime) {
      const size = await Filesystem.size(filepath).catch(() => 0)
      if (size > ATTACH_MAX_BYTES) {
        toast.show({
          variant: "error",
          message: `${filename} is ${formatBytes(size)} — media attachments must be under ${formatBytes(ATTACH_MAX_BYTES)}`,
        })
        return
      }
      const content = await Filesystem.readArrayBuffer(filepath)
        .then((buffer) => Buffer.from(buffer).toString("base64"))
        .catch(() => undefined)
      if (content) {
        await pasteAttachment({ filename, filepath, mime, content })
        return
      }
    }

    const text = await Filesystem.readText(filepath).catch(() => undefined)
    if (text === undefined) return
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    if (
      isLargeText(normalized.trim()) &&
      kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary)
    ) {
      ctx.pasteText(normalized, `[File: ${filename}]`)
      return
    }
    el.insertText(normalized)
    setTimeout(() => {
      const live = input()
      if (!live || live.isDestroyed) return
      live.getLayoutNode().markDirty()
      renderer.requestRender()
    }, 0)
  }

  return { pasteAttachment, attachPath }
}
