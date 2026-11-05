/**
 * Translate OpenTUI input events into the bytes an embedded terminal expects.
 *
 * Keys are forwarded as the raw sequence the outer terminal produced, so
 * application-cursor mode, SS3 keypad sequences and modified keys keep working
 * without a second keymap. Mouse events become SGR sequences; the xterm buffer
 * tells us which tracking mode the child enabled.
 */
import type { KeyEvent, MouseEvent } from "@opentui/core"

export type MouseMode = "none" | "x10" | "vt200" | "drag" | "any"

const MODE = {
  shift: 4,
  alt: 8,
  ctrl: 16,
} as const

function modifiers(event: MouseEvent) {
  return (
    (event.modifiers.shift ? MODE.shift : 0) +
    (event.modifiers.alt ? MODE.alt : 0) +
    (event.modifiers.ctrl ? MODE.ctrl : 0)
  )
}

function button(event: MouseEvent) {
  // OpenTUI reports a wheel event as type=scroll, button=1 and puts the
  // direction in `scroll`; the raw button value is not 64/65 here.
  if (event.type === "scroll") {
    const direction = event.scroll?.direction
    if (direction === "up") return 64
    if (direction === "down") return 65
    if (direction === "left") return 66
    if (direction === "right") return 67
  }
  if (event.button === 1) return 1
  if (event.button === 2) return 2
  // OpenTUI's MouseButton enum uses 4/5; the raw SGR parser and the test
  // harness use 64/65. Accept both.
  if (event.button === 4 || event.button === 64) return 64
  if (event.button === 5 || event.button === 65) return 65
  if (event.button === 66) return 66
  if (event.button === 67) return 67
  if (event.scroll?.direction === "up") return 64
  if (event.scroll?.direction === "down") return 65
  if (event.scroll?.direction === "left") return 66
  if (event.scroll?.direction === "right") return 67
  return 0
}

function enabled(mode: MouseMode, type: MouseEvent["type"], dragging: boolean) {
  if (mode === "none") return false
  if (type === "scroll") return mode !== "x10"
  if (type === "down") return true
  if (type === "up" || type === "drag-end") return mode === "vt200" || mode === "drag" || mode === "any"
  // Hover motion is deliberately dropped: the child enables 1003 ("any"),
  // and forwarding every pixel of hover makes lazygit repaint continuously
  // while the embedder reparses the whole grid. Drag motion still works.
  if (type === "move" || type === "drag") return dragging && (mode === "drag" || mode === "any")
  return false
}

/**
 * SGR mouse report. `originX/originY` are the panel's absolute screen cell, so
 * the child receives coordinates relative to its own frame.
 */
export function mouseSequence(
  event: MouseEvent,
  originX: number,
  originY: number,
  mode: MouseMode,
): string | undefined {
  // Motion is only a drag when the renderer says a button is held. Never let
  // hover motion (even if it arrives as type "drag") reach the child: lazygit
  // repaints the whole frame for every motion event.
  const dragging = event.isDragging === true && (event.type === "move" || event.type === "drag")
  if (!enabled(mode, event.type, dragging)) return undefined
  if (event.type === "move" && !dragging && mode !== "any") return undefined

  const x = Math.max(1, Math.floor(event.x - originX + 1))
  const y = Math.max(1, Math.floor(event.y - originY + 1))
  let code = event.type === "move" && !dragging ? 3 : button(event)
  if (event.type === "move" || event.type === "drag" || dragging) code += 32
  code += modifiers(event)
  const final = event.type === "up" || event.type === "drag-end" ? "m" : "M"
  return `\x1b[<${code};${x};${y}${final}`
}

/** Keys owned by NoCowboy even while a terminal is focused. */
export function reserved(event: KeyEvent) {
  if (!event.ctrl) return false
  return event.name === "c" || event.name === "b"
}

/** Ctrl+\\ returns to the tab bar. `name` is the backslash for the raw 0x1c byte. */
export function detachKey(event: KeyEvent) {
  return event.ctrl && (event.name === "\\" || event.name === "backslash")
}
