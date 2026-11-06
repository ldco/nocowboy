import { createEffect, createSignal } from "solid-js"
import { useKV } from "@tui/context/kv"

// Module-level signals — no component owner needed for simple state.
// Consumers: TopBar (no useScreen), app.tsx overlay (inside ScreenProvider).
// BottomBar cannot read this signal (has useScreen, loses context on ownerless re-render).
export const [sidebarOpen, setSidebarOpen] = createSignal(false)

/**
 * Sidebar geometry. The sidebar sits on the RIGHT of the session row (where it
 * has always been), immediately after the transcript, with a one-column
 * divider on its left edge. The pointer column maps to the width from the
 * right: dragging the divider left widens the sidebar, dragging it right
 * shrinks it no further than the base width.
 */
export const DEFAULT_SIDEBAR_WIDTH = 42
export const MAX_SIDEBAR_WIDTH = 80
/** The main panel keeps at least this many columns so it never collapses. */
export const MIN_MAIN_WIDTH = 40
export const SIDEBAR_DIVIDER_WIDTH = 1

export const SIDEBAR_WIDTH_KEY = "sidebar_width"

export const [sidebarWidth, setSidebarWidth] = createSignal(DEFAULT_SIDEBAR_WIDTH)
export const [sidebarDragging, setSidebarDragging] = createSignal(false)

// The persisted width is restored once per process; later mounts (session
// switches, tab remounts) keep the live value instead of rereading disk.
let restored = false

export function maxSidebarWidth(terminalWidth: number): number {
  return Math.max(
    DEFAULT_SIDEBAR_WIDTH,
    Math.min(MAX_SIDEBAR_WIDTH, terminalWidth - MIN_MAIN_WIDTH - SIDEBAR_DIVIDER_WIDTH),
  )
}

/**
 * One-way clamp: the sidebar can only grow from DEFAULT_WIDTH up to the
 * terminal-safe maximum. Any width below the base snaps back.
 */
export function clampSidebarWidth(width: number, terminalWidth: number): number {
  return Math.max(
    DEFAULT_SIDEBAR_WIDTH,
    Math.min(maxSidebarWidth(terminalWidth), Math.round(width)),
  )
}

/**
 * Width implied by a pointer column on the divider's left edge, when the
 * sidebar is anchored to the RIGHT of the terminal. The divider occupies one
 * column immediately left of the sidebar, so it is at
 * `terminalWidth - width - SIDEBAR_DIVIDER_WIDTH`.
 */
export function sidebarWidthFromPointer(pointerX: number, terminalWidth: number): number {
  return clampSidebarWidth(terminalWidth - pointerX - SIDEBAR_DIVIDER_WIDTH, terminalWidth)
}

export function toggle(): void {
  setSidebarOpen((prev) => !prev)
}

/**
 * Live width plus drag actions shared by the session row, the sidebar itself
 * and the divider. `dragTo` updates the signal on every mousemove; the KV write
 * happens only in `end`, so a drag is one persistence operation.
 */
export function useSidebarResize(terminalWidth: () => number) {
  const kv = useKV()

  createEffect(() => {
    const width = terminalWidth()
    if (!kv.ready || width <= 0) return
    if (!restored) {
      restored = true
      const stored = Number(kv.get(SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH))
      setSidebarWidth(clampSidebarWidth(Number.isFinite(stored) ? stored : DEFAULT_SIDEBAR_WIDTH, width))
      return
    }
    // A terminal that shrank must not leave the sidebar wider than the safe
    // maximum; the main panel always keeps MIN_MAIN_WIDTH columns.
    setSidebarWidth((current) => clampSidebarWidth(current, width))
  })

  return {
    width: sidebarWidth,
    dragging: sidebarDragging,
    begin() {
      setSidebarDragging(true)
    },
    dragTo(pointerX: number) {
      if (!sidebarDragging()) return
      setSidebarWidth(sidebarWidthFromPointer(pointerX, terminalWidth()))
    },
    end() {
      if (!sidebarDragging()) return
      setSidebarDragging(false)
      kv.set(SIDEBAR_WIDTH_KEY, sidebarWidth())
    },
  }
}
