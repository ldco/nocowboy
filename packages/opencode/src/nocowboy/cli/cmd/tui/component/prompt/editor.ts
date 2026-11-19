/**
 * The editor-context cell of the prompt: which file/selection the editor
 * reported, its truncated label, and the dismissal that hides it until the
 * selection changes.
 */

import path from "path"
import { createMemo, createSignal } from "solid-js"
import { editorSelectionKey } from "@tui/context/editor"
import { getEditorRangeLabel, hasEditorRangeSelection } from "./format"
import { Locale } from "@/util/locale"

type KV = ReturnType<typeof import("@tui/context/kv").useKV>
type EditorApi = ReturnType<typeof import("@tui/context/editor").useEditorContext>
type Dimensions = { width: number }

export function createPromptEditorContext(ctx: {
  kv: KV
  editor: EditorApi
  dimensions: () => Dimensions
  Locale: typeof Locale
}) {
  const { kv, editor, dimensions, Locale } = ctx
  const fileContextEnabled = createMemo(() => kv.get("file_context_enabled", true))
  const [dismissedEditorSelectionKey, setDismissedEditorSelectionKey] = createSignal<string>()
  const editorContext = createMemo(() => {
    const selection = fileContextEnabled() ? editor.selection() : undefined
    if (!selection) return
    return editorSelectionKey(selection) === dismissedEditorSelectionKey() ? undefined : selection
  })
  const editorPath = createMemo(() => editorContext()?.filePath)
  const editorSelectionLabel = createMemo(() => {
    const ranges = editorContext()?.ranges
    if (!ranges) return
    const first = ranges.find(hasEditorRangeSelection) ?? ranges[0]
    if (!first) return
    return [getEditorRangeLabel(first), ranges.length > 1 ? `+${ranges.length - 1}` : undefined]
      .filter(Boolean)
      .join(" ")
  })
  const editorFileLabel = createMemo(() => {
    const value = editorPath()
    if (!value) return
    const filename = path.basename(value)
    const file = /^index\.[^./]+$/.test(filename)
      ? [path.basename(path.dirname(value)), filename].filter(Boolean).join("/")
      : filename
    return `${file.split(path.sep).join("/")}${editorSelectionLabel() ?? ""}`
  })
  const editorFileLabelDisplay = createMemo(() => {
    const file = editorFileLabel()
    if (!file) return
    return Locale.truncateMiddle(file, Math.max(12, Math.min(48, Math.floor(dimensions().width / 3))))
  })
  const editorContextLabelState = createMemo(() => editor.labelState())
  function dismissEditorContext() {
    setDismissedEditorSelectionKey(editorSelectionKey(editorContext()))
    editor.clearSelection()
  }
  return { editorContext, editorFileLabelDisplay, editorContextLabelState, dismissEditorContext }
}
