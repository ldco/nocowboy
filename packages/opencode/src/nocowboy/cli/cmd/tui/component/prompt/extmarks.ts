/**
 * The draft's parts and its extmarks are two views of the same text: these two
 * functions keep them in sync after a paste, an undo, or a programmatic reset.
 */

import { produce } from "solid-js/store"
import type { SetStoreFunction } from "solid-js/store"
import type { TextareaRenderable } from "@opentui/core"
import type { PromptInfo } from "@tui/context/prompt"
import type { PromptStoreState } from "./store"

type Part = PromptInfo["parts"][number]

type PartStyles = { fileStyleId: number; agentStyleId: number; pasteStyleId: number }

type PartSpan = { start: number; end: number; virtualText: string; styleId: number | undefined }

/** Where a part sits in the buffer, or undefined when the part carries no virtual text. */
function partSpan(part: Part, styles: PartStyles): PartSpan {
  if (part.type === "file" && part.source?.text)
    return { ...part.source.text, virtualText: part.source.text.value, styleId: styles.fileStyleId }
  if (part.type === "agent" && part.source)
    return {
      start: part.source.start,
      end: part.source.end,
      virtualText: part.source.value,
      styleId: styles.agentStyleId,
    }
  if (part.type === "text" && part.source?.text)
    return { ...part.source.text, virtualText: part.source.text.value, styleId: styles.pasteStyleId }
  return { start: 0, end: 0, virtualText: "", styleId: undefined }
}

export function createPromptExtmarks(ctx: {
  input: () => TextareaRenderable | undefined
  setStore: SetStoreFunction<PromptStoreState>
  fileStyleId: number
  agentStyleId: number
  pasteStyleId: number
  promptPartTypeId: () => number
}) {
  const { input, setStore, fileStyleId, agentStyleId, pasteStyleId, promptPartTypeId } = ctx
  const styles: PartStyles = { fileStyleId, agentStyleId, pasteStyleId }

  function restoreExtmarksFromParts(parts: PromptInfo["parts"]) {
    const el = input()
    if (!el) return
    el.extmarks.clear()
    setStore("extmarkToPartIndex", new Map())

    parts.forEach((part, partIndex) => {
      const span = partSpan(part, styles)
      if (!span.virtualText) return
      const extmarkId = el.extmarks.create({
        start: span.start,
        end: span.end,
        virtual: true,
        styleId: span.styleId,
        typeId: promptPartTypeId(),
      })
      setStore("extmarkToPartIndex", (map: Map<number, number>) => {
        const newMap = new Map(map)
        newMap.set(extmarkId, partIndex)
        return newMap
      })
    })
  }

  function syncExtmarksWithPromptParts() {
    const el = input()
    if (!el) return
    const allExtmarks = el.extmarks.getAllForTypeId(promptPartTypeId())
    setStore(
      produce((draft) => {
        const newMap = new Map<number, number>()
        const newParts: typeof draft.prompt.parts = []

        for (const extmark of allExtmarks) {
          const partIndex = draft.extmarkToPartIndex.get(extmark.id)
          if (partIndex === undefined) continue
          const part = draft.prompt.parts[partIndex]
          if (!part) continue
          moveSource(part, extmark.start, extmark.end)
          newMap.set(extmark.id, newParts.length)
          newParts.push(part)
        }

        draft.extmarkToPartIndex = newMap
        draft.prompt.parts = newParts
      }),
    )
  }

  return { restoreExtmarksFromParts, syncExtmarksWithPromptParts }
}

/** The extmark is the source of truth for a part's coordinates. */
function moveSource(part: Part, start: number, end: number) {
  if (part.type === "agent" && part.source) {
    part.source.start = start
    part.source.end = end
    return
  }
  if ((part.type === "file" || part.type === "text") && part.source?.text) {
    part.source.text.start = start
    part.source.text.end = end
  }
}
