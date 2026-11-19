/**
 * Clipboard, file-path and attachment intake for the prompt input.
 *
 * Every insert records an extmark and a matching part so the submitted prompt
 * can expand the virtual text back into the real payload. The bodies are moved
 * verbatim from `prompt/index.tsx`; only the surrounding state is passed in.
 */

import type { SetStoreFunction } from "solid-js/store"
import { produce } from "solid-js/store"
import { TextareaRenderable } from "@opentui/core"
import path from "path"
import { fileURLToPath } from "url"
import { Filesystem } from "@/util/filesystem"
import { useKV } from "@tui/context/kv"
import { useSync } from "@tui/context/sync"
import { useToast } from "@tui/ui/toast"
import { useRenderer } from "@opentui/solid"
import { iife } from "@/util/iife"
import {
  ATTACH_MAX_BYTES,
  classifyAttachment,
  formatBytes,
  isLargeText,
} from "@/nocowboy/cli/cmd/tui/component/prompt/format"
import type { PromptStoreState } from "@/nocowboy/cli/cmd/tui/component/prompt/store"
import type { PromptInfo } from "@tui/context/prompt"

export type PromptPasteContext = {
  input: () => TextareaRenderable
  parts: () => PromptInfo["parts"]
  setStore: SetStoreFunction<PromptStoreState>
  pasteStyleId: number
  promptPartTypeId: () => number
  toast: ReturnType<typeof useToast>
  pasteAttachment: (file: { filename?: string; filepath?: string; content: string; mime: string }) => Promise<void>
  kv: ReturnType<typeof useKV>
  sync: ReturnType<typeof useSync>
  renderer: ReturnType<typeof useRenderer>
}

export function createPromptPaste(ctx: PromptPasteContext) {
  function pasteText(text: string, virtualText: string) {
    const { input, setStore, pasteStyleId, promptPartTypeId } = ctx
    const el = input()
    const currentOffset = el.visualCursor.offset
    const extmarkStart = currentOffset
    const extmarkEnd = extmarkStart + virtualText.length

    el.insertText(virtualText + " ")

    const extmarkId = el.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId: pasteStyleId,
      typeId: promptPartTypeId(),
    })

    setStore(
      produce((draft) => {
        const partIndex = draft.prompt.parts.length
        draft.prompt.parts.push({
          type: "text" as const,
          text,
          source: {
            text: {
              start: extmarkStart,
              end: extmarkEnd,
              value: virtualText,
            },
          },
        })
        draft.extmarkToPartIndex.set(extmarkId, partIndex)
      }),
    )
  }

  async function pasteInputText(text: string) {
    const { input, toast, kv, sync, renderer } = ctx
    const el = input()
    const normalizedText = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    const pastedContent = normalizedText.trim()
    const filepath = iife(() => {
      const raw = pastedContent.replace(/^['"]+|['"]+$/g, "")
      if (raw.startsWith("file://")) {
        try {
          return fileURLToPath(raw)
        } catch {
          /* not a file path → paste as text */
        }
      }
      if (process.platform === "win32") return raw
      return raw.replace(/\\(.)/g, "$1")
    })
    const isUrl = /^(https?):\/\//.test(filepath)
    if (!isUrl) {
      try {
        const mime = await Filesystem.mimeType(filepath)
        const filename = path.basename(filepath)
        const kind = classifyAttachment(mime)
        if (kind === "svg") {
          const content = await Filesystem.readText(filepath).catch(() => {})
          if (content) {
            pasteText(content, `[SVG: ${filename ?? "image"}]`)
            return
          }
        }
        if (kind === "media") {
          const size = await Filesystem.size(filepath).catch(() => 0)
          if (size > ATTACH_MAX_BYTES) {
            toast.show({
              variant: "error",
              message: `${filename ?? "attachment"} is ${formatBytes(size)} — media attachments must be under ${formatBytes(ATTACH_MAX_BYTES)}`,
            })
          } else {
            const content = await Filesystem.readArrayBuffer(filepath)
              .then((buffer) => Buffer.from(buffer).toString("base64"))
              .catch(() => {})
            if (content) {
              await ctx.pasteAttachment({
                filename,
                filepath,
                mime,
                content,
              })
              return
            }
          }
        }
      } catch {
        /* not a file path → paste as text */
      }
    }

    if (
      isLargeText(pastedContent) &&
      kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary)
    ) {
      const lineCount = (pastedContent.match(/\n/g)?.length ?? 0) + 1
      pasteText(pastedContent, `[Pasted ~${lineCount} lines]`)
      return
    }

    el.insertText(normalizedText)

    setTimeout(() => {
      const live = input()
      if (!live || live.isDestroyed) return
      live.getLayoutNode().markDirty()
      renderer.requestRender()
    }, 0)
  }

  return { pasteText, pasteInputText }
}
