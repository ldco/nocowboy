/**
 * What the transcript does to itself: process cleanup when the session changes,
 * message-boundary scrolling, the scroll-into-view history refetch and the child
 * session jumps. Kept out of the route component so the view stays readable.
 */

import { onCleanup, onMount } from "solid-js"
import type { useDialog } from "@tui/ui/dialog"
import type { useSync } from "@tui/context/sync"
import type { SessionRoute } from "@tui/context/route"
import type { RouteContext } from "@tui/context/route"
import type { useRenderer } from "@opentui/solid"
import { CliRenderEvents } from "@opentui/core"
import type { ScrollBoxRenderable } from "@opentui/core"
import type { Message, Session } from "@nocowboy/sdk/v2"
import { dueRefetches, visibleTrimmedIDs } from "@tui/context/part-window"

export type SessionActionsInput = {
  route: SessionRoute
  session: () => Session | undefined
  children: () => Session[]
  messages: () => Message[]
  sync: ReturnType<typeof useSync>
  dialog: ReturnType<typeof useDialog>
  navigate: RouteContext["navigate"]
  renderer: ReturnType<typeof useRenderer>
  scroll: () => ScrollBoxRenderable
}

/** Message-boundary scrolling: the next or previous visible message. */
function createMessageNavigation(input: SessionActionsInput) {
  // Helper: Find next visible message boundary in direction
  const findNextVisibleMessage = (direction: "next" | "prev"): string | null => {
    const children = input.scroll().getChildren()
    const messagesList = input.messages()
    const scrollTop = input.scroll().y

    // Get visible messages sorted by position, filtering for valid non-synthetic, non-ignored content
    const visibleMessages = children
      .filter((c) => {
        if (!c.id) return false
        const message = messagesList.find((m) => m.id === c.id)
        if (!message) return false

        // Check if message has valid non-synthetic, non-ignored text parts
        const parts = input.sync.data.part[message.id]
        if (!parts || !Array.isArray(parts)) return false

        return parts.some((part) => part && part.type === "text" && !part.synthetic && !part.ignored)
      })
      .sort((a, b) => a.y - b.y)

    if (visibleMessages.length === 0) return null

    if (direction === "next") {
      // Find first message below current position
      return visibleMessages.find((c) => c.y > scrollTop + 10)?.id ?? null
    }
    // Find last message above current position
    return [...visibleMessages].reverse().find((c) => c.y < scrollTop - 10)?.id ?? null
  }

  // Helper: Scroll to message in direction or fallback to page scroll
  const scrollToMessage = (direction: "next" | "prev", dialog: ReturnType<typeof useDialog>) => {
    const targetID = findNextVisibleMessage(direction)

    if (!targetID) {
      input.scroll().scrollBy(direction === "next" ? input.scroll().height : -input.scroll().height)
      dialog.clear()
      return
    }

    // Jumping to a message is exactly the "back into view" case: a trimmed
    // message would otherwise scroll into an empty row.
    void input.sync.parts.ensure(targetID)
    const child = input
      .scroll()
      .getChildren()
      .find((c) => c.id === targetID)
    if (child) input.scroll().scrollBy(child.y - input.scroll().y - 1)
    dialog.clear()
  }

  return { findNextVisibleMessage, scrollToMessage }
}

/** Scroll-into-view refetch for trimmed rows. */
function createScrollRefetch(input: SessionActionsInput) {
  // ── Scroll-into-view refetch ─────────────────────────────────────────────
  // A trimmed row renders as a "load history" affordance. Scrolling it into
  // view is an explicit request for that row, so it refetches itself instead of
  // waiting for a click. The scan is pure (`visibleTrimmedIDs`), the frame
  // listener costs one integer compare while the viewport does not move, and
  // `dueRefetches` allows at most one request per id per retry window so a fast
  // scroll cannot stampede the server.
  const refetchAttempts = new Map<string, number>()
  let lastViewportTop = Number.NaN

  function refetchVisibleTrimmed() {
    const scroll = input.scroll()
    if (!scroll || scroll.isDestroyed) return
    const ids = dueRefetches({
      ids: visibleTrimmedIDs({
        rows: scroll.getChildren(),
        viewportTop: scroll.y,
        viewportHeight: scroll.height,
        trimmed: input.sync.data.trimmed,
      }),
      attempts: refetchAttempts,
      now: Date.now(),
    })
    for (const id of ids) void input.sync.parts.ensure(id)
  }

  onMount(() => {
    // A frame is emitted after each render, so every scroll (wheel, keys,
    // scrollbar drag) is covered by one listener — opentui dispatches the wheel
    // through `onMouseEvent`, which a row-level handler would miss. The listener
    // does not force renders: the render loop stops when the view is static.
    const onFrame = () => {
      const scroll = input.scroll()
      if (!scroll || scroll.isDestroyed) return
      const top = scroll.y
      if (top === lastViewportTop) return
      lastViewportTop = top
      refetchVisibleTrimmed()
    }
    input.renderer.on(CliRenderEvents.FRAME, onFrame)
    onCleanup(() => input.renderer.off(CliRenderEvents.FRAME, onFrame))
    onFrame()
  })

  return { refetchVisibleTrimmed }
}

/** Bottom jump and the child session switches. */
function createSessionJumps(input: SessionActionsInput) {
  function toBottom() {
    setTimeout(() => {
      const scroll = input.scroll()
      if (!scroll || scroll.isDestroyed) return
      scroll.scrollTo(scroll.scrollHeight)
    }, 50)
  }

  function moveFirstChild() {
    if (input.children().length === 1) return
    const next = input.children().find((x) => !!x.parentID)
    if (next) {
      input.navigate({
        type: "session",
        sessionID: next.id,
      })
    }
  }

  function moveChild(direction: number) {
    if (input.children().length === 1) return

    const sessions = input.children().filter((x) => !!x.parentID)
    let next = sessions.findIndex((x) => x.id === input.session()?.id) - direction

    if (next >= sessions.length) next = 0
    if (next < 0) next = sessions.length - 1
    if (sessions[next]) {
      input.navigate({
        type: "session",
        sessionID: sessions[next].id,
      })
    }
  }

  function childSessionHandler(func: () => void) {
    return () => {
      if (!input.session()?.parentID || input.dialog.stack.length > 0) return
      func()
    }
  }

  return { toBottom, moveFirstChild, moveChild, childSessionHandler }
}

export function createSessionActions(input: SessionActionsInput) {
  return {
    ...createMessageNavigation(input),
    ...createScrollRefetch(input),
    ...createSessionJumps(input),
  }
}
