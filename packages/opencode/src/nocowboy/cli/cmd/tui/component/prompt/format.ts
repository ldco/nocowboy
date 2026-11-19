/**
 * Pure formatting and classification helpers for the prompt component.
 *
 * They were inline in `prompt/index.tsx`; nothing here touches Solid state or
 * the TUI context, so the component keeps only the wiring.
 */

import { RGBA } from "@opentui/core"
import type { EditorSelection } from "@tui/context/editor"

export const DRAFT_RETENTION_MIN_CHARS = 20

/** Media attachments above this size are refused: base64 adds ~33% and the
 *  encode runs synchronously on the TUI thread. */
export const ATTACH_MAX_BYTES = 25 * 1024 * 1024

/** Shared classification for the clipboard paste and the file picker. */
export function classifyAttachment(mime: string | undefined): "svg" | "media" | "text" {
  if (mime === "image/svg+xml") return "svg"
  if (mime && (mime.startsWith("image/") || mime === "application/pdf")) return "media"
  return "text"
}

/** A text body large enough to be collapsed instead of inserted verbatim. */
export function isLargeText(text: string): boolean {
  return (text.match(/\n/g)?.length ?? 0) + 1 >= 5 || text.length > 800
}

export function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function randomIndex(count: number) {
  if (count <= 0) return 0
  return Math.floor(Math.random() * count)
}

export function fadeColor(color: RGBA, alpha: number) {
  return RGBA.fromValues(color.r, color.g, color.b, color.a * alpha)
}

export function hasEditorRangeSelection(selection: EditorSelection["ranges"][number]) {
  return (
    selection.selection.start.line !== selection.selection.end.line ||
    selection.selection.start.character !== selection.selection.end.character
  )
}

export function getEditorRangeLabel(selection: EditorSelection["ranges"][number]) {
  if (!hasEditorRangeSelection(selection)) return
  if (selection.selection.start.line === selection.selection.end.line) return `#${selection.selection.start.line}`
  return `#${selection.selection.start.line}-${selection.selection.end.line}`
}

export function formatEditorContext(selection: EditorSelection) {
  const selected = selection.ranges.filter(hasEditorRangeSelection)
  if (selected.length === 0)
    return `<system-reminder>Note: The user opened the file "${selection.filePath}". This may or may not be relevant to the current task.</system-reminder>\n`

  const ranges = selected.map((range, index) => {
    const prefix = selected.length > 1 ? `Selection ${index + 1}: ` : ""
    return `Note: The user selected ${prefix}${getEditorRangeLabel(range)} from "${selection.filePath}". \`\`\`${range.text}\`\`\`\n\n`
  })

  return `<system-reminder>${ranges.join("\n")} This may or may not be relevant to the current task.</system-reminder>\n`
}
