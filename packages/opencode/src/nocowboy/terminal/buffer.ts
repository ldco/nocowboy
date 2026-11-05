/**
 * Snapshot an xterm-headless buffer into the minimal segment model OpenTUI can
 * render. The terminal emulator lives in the view; this module only turns its
 * cell grid into lines and keeps each style run intact, so a 200x50 screen
 * becomes a few dozen `<span>`s instead of thousands.
 */
import type { IBufferCell, Terminal } from "@xterm/headless"

export type CellStyle = {
  fg?: string
  bg?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  dim?: boolean
  strikethrough?: boolean
  reverse?: boolean
}

export type Segment = {
  text: string
  style: CellStyle
}

export type Line = Segment[]

const ANSI = [
  "#000000",
  "#cd3131",
  "#0dbc79",
  "#e5e510",
  "#2472c8",
  "#bc3fbc",
  "#11a8cd",
  "#e5e5e5",
  "#666666",
  "#f14c4c",
  "#23d18b",
  "#f5f543",
  "#3b8eea",
  "#d670d6",
  "#29b8db",
  "#ffffff",
] as const

const CUBE = [0, 95, 135, 175, 215, 255] as const

/** xterm's 256-colour palette: 16 ANSI, 6x6x6 cube, 24 greys. */
export function paletteColor(index: number): string {
  if (index < 16) return ANSI[index] ?? ANSI[0]
  if (index < 232) {
    const value = index - 16
    const r = CUBE[Math.floor(value / 36) % 6]!
    const g = CUBE[Math.floor(value / 6) % 6]!
    const b = CUBE[value % 6]!
    return hex(r, g, b)
  }
  const grey = 8 + (index - 232) * 10
  return hex(grey, grey, grey)
}

function hex(r: number, g: number, b: number) {
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`
}

function rgb(value: number) {
  return hex((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff)
}

export function styleOf(cell: IBufferCell): CellStyle {
  return {
    fg: cell.isFgDefault() ? undefined : cell.isFgRGB() ? rgb(cell.getFgColor()) : paletteColor(cell.getFgColor()),
    bg: cell.isBgDefault() ? undefined : cell.isBgRGB() ? rgb(cell.getBgColor()) : paletteColor(cell.getBgColor()),
    bold: !!cell.isBold(),
    italic: !!cell.isItalic(),
    underline: !!cell.isUnderline(),
    dim: !!cell.isDim(),
    strikethrough: !!cell.isStrikethrough(),
    reverse: !!cell.isInverse(),
  }
}

function plain(style: CellStyle) {
  return (
    style.fg === undefined &&
    style.bg === undefined &&
    !style.bold &&
    !style.italic &&
    !style.underline &&
    !style.dim &&
    !style.strikethrough &&
    !style.reverse
  )
}

/** Drop the terminal's blank tail so a 200-col line does not become a 200-cell span. */
function trim(segments: Segment[]) {
  while (segments.length > 0) {
    const last = segments[segments.length - 1]!
    if (!plain(last.style)) break
    last.text = last.text.replace(/ +$/, "")
    if (last.text.length > 0) break
    segments.pop()
  }
  return segments
}

function sameStyle(a: CellStyle, b: CellStyle) {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.dim === b.dim &&
    a.strikethrough === b.strikethrough &&
    a.reverse === b.reverse
  )
}

/**
 * Read the visible viewport. `height` is the panel height, not the terminal's
 * configured rows: the panel can be laid out after xterm is created, and a
 * resize lands one frame later.
 */
export function snapshot(term: Terminal, height: number, options: { cursor?: boolean } = {}): Line[] {
  const buffer = term.buffer.active
  const cell = buffer.getNullCell()
  const start = Math.max(0, buffer.viewportY)
  const cursor = options.cursor === false ? undefined : { x: buffer.cursorX, y: buffer.cursorY }
  const lines: Line[] = []

  for (let y = 0; y < height; y++) {
    const line = buffer.getLine(start + y)
    if (!line) {
      lines.push([])
      continue
    }
    const segments: Segment[] = []
    let current: Segment | undefined
    for (let x = 0; x < term.cols; x++) {
      const value = line.getCell(x, cell)
      if (!value) break
      if (value.getWidth() === 0) continue
      const text = value.getChars() || " "
      const style = styleOf(value)
      if (cursor && cursor.x === x && cursor.y === start + y) style.reverse = true
      if (current && sameStyle(current.style, style)) {
        current.text += text
      } else {
        current = { text, style }
        segments.push(current)
      }
    }
    lines.push(trim(segments))
  }
  return lines
}
