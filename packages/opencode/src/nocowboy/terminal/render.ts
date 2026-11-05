/**
 * Turn a styled snapshot line into one StyledText chunk list. The terminal
 * renders one TextRenderable per row and updates its content in place; creating
 * a renderable per span on every lazygit redraw was the main source of lag.
 */
import { RGBA, StyledText, TextAttributes, type TextChunk } from "@opentui/core"
import type { CellStyle, Line } from "./buffer"

const colors = new Map<string, RGBA>()

function color(value: string | undefined) {
  if (!value) return undefined
  let cached = colors.get(value)
  if (!cached) {
    cached = RGBA.fromHex(value)
    colors.set(value, cached)
  }
  return cached
}

function attributes(style: CellStyle) {
  let value = 0
  if (style.bold) value |= TextAttributes.BOLD
  if (style.italic) value |= TextAttributes.ITALIC
  if (style.underline) value |= TextAttributes.UNDERLINE
  if (style.dim) value |= TextAttributes.DIM
  if (style.strikethrough) value |= TextAttributes.STRIKETHROUGH
  if (style.reverse) value |= TextAttributes.INVERSE
  return value
}

export function styledLine(line: Line): StyledText {
  return new StyledText(
    line.map(
      (segment): TextChunk => ({
        __isChunk: true,
        text: segment.text,
        fg: color(segment.style.fg),
        bg: color(segment.style.bg),
        attributes: attributes(segment.style),
      }),
    ),
  )
}

export const BLANK = new StyledText([{ __isChunk: true, text: " " }])
