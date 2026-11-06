/** @jsxImportSource @opentui/solid */
/**
 * Mouse-resizable sidebar.
 *
 * The sidebar is anchored to the RIGHT in every screen; its one-column divider
 * sits immediately left of it, so dragging the divider LEFT widens the panel.
 * These tests mount the real Session route (Sidebar + SidebarDivider + row drag
 * handlers) and prove the sidebar never changes sides, the one-way clamp, the
 * live drag highlight, width preservation across show/hide, and that the narrow
 * overlay never enters resize mode.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
import { ScreenProvider } from "@/nocowboy/components/nocowboy-bars"
import { Session } from "@/nocowboy/cli/cmd/tui/routes/session"
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  setSidebarOpen,
  setSidebarWidth,
  sidebarOpen,
  sidebarWidth,
  toggle,
} from "@/nocowboy/cli/cmd/tui/context/sidebar-state"
import { mountHeadless, waitForText, type HeadlessHarness } from "../../../../cli/tui/headless-harness"

const WIDTH = 220
const HEIGHT = 40

let current: HeadlessHarness | undefined

beforeEach(() => {
  setSidebarOpen(false)
  setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)
})

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

/** Cell column of the divider glyph, derived from rendered span widths. */
function dividerSpan(harness: HeadlessHarness) {
  const frame = harness.renderer.captureSpans()
  for (let y = 0; y < frame.lines.length; y++) {
    let x = 0
    for (const span of frame.lines[y]!.spans) {
      const index = span.text.indexOf("│")
      if (index >= 0) return { x: x + index, y, fg: span.fg }
      x += span.width
    }
  }
  throw new Error(`divider not found:\n${harness.renderer.captureCharFrame()}`)
}

async function mountSession(width = WIDTH) {
  process.env["NOCOWBOY_ROUTE"] = JSON.stringify({ type: "session", sessionID: "ses_harness" })
  setSidebarOpen(true)
  current = await mountHeadless(
    () => (
      <ScreenProvider>
        <Session />
      </ScreenProvider>
    ),
    { width, height: HEIGHT },
  )
  await waitForText(current.renderer, "Info · alt+←/→")
  return current
}

const mountColumn = () => mountSession()

async function drag(harness: HeadlessHarness, fromX: number, toX: number) {
  await harness.renderer.mockMouse.drag(fromX, HEIGHT - 5, toX, HEIGHT - 5)
  await harness.renderer.renderOnce()
}

const dividerX = (width: number) => width - DEFAULT_SIDEBAR_WIDTH - 1

test("the sidebar stays on the right of the transcript", async () => {
  const harness = await mountColumn()
  const divider = dividerSpan(harness)
  expect(divider.x).toBe(dividerX(WIDTH))

  // The sidebar's own content is to the RIGHT of the divider, never left of
  // the transcript: opening a chat must not flip the layout.
  const frame = harness.renderer.captureCharFrame()
  const info = frame.split("\n").find((line) => line.includes("Info · alt+←/→"))!
  expect(info.indexOf("Info")).toBeGreaterThan(divider.x)
})

test("dragging left grows the sidebar to MAX_WIDTH and no further", async () => {
  const harness = await mountColumn()
  const divider = dividerSpan(harness)
  expect(divider.x).toBe(dividerX(WIDTH))

  // Dragging the left-edge divider further left widens the right-anchored panel.
  await drag(harness, divider.x, WIDTH - MAX_SIDEBAR_WIDTH - 20)

  expect(sidebarWidth()).toBe(MAX_SIDEBAR_WIDTH)
  expect(dividerSpan(harness).x).toBe(WIDTH - MAX_SIDEBAR_WIDTH - 1)

  // A second leftward drag at the ceiling must not move it.
  await drag(harness, dividerSpan(harness).x, 1)
  expect(sidebarWidth()).toBe(MAX_SIDEBAR_WIDTH)
})

test("dragging right clamps at DEFAULT_WIDTH and never narrows the sidebar", async () => {
  const harness = await mountColumn()
  await drag(harness, dividerSpan(harness).x, WIDTH - MAX_SIDEBAR_WIDTH - 20)
  expect(sidebarWidth()).toBe(MAX_SIDEBAR_WIDTH)

  await drag(harness, dividerSpan(harness).x, WIDTH - 5)

  expect(sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH)
  expect(dividerSpan(harness).x).toBe(dividerX(WIDTH))
})

test("the divider has an accent look during a drag", async () => {
  const harness = await mountColumn()
  const rest = dividerSpan(harness).fg.toString()

  await harness.renderer.mockMouse.pressDown(dividerSpan(harness).x, HEIGHT - 5)
  await harness.renderer.renderOnce()
  const during = dividerSpan(harness).fg.toString()
  expect(during).not.toBe(rest)

  await harness.renderer.mockMouse.release(dividerSpan(harness).x, HEIGHT - 5)
  await harness.renderer.renderOnce()
  expect(dividerSpan(harness).fg.toString()).toBe(rest)
})

test("Ctrl+X b hides and shows the sidebar with the width preserved", async () => {
  const harness = await mountColumn()
  await drag(harness, dividerSpan(harness).x, WIDTH - 60 - 1)
  expect(sidebarWidth()).toBe(60)

  toggle()
  await harness.renderer.renderOnce()
  expect(sidebarOpen()).toBe(false)
  expect(harness.renderer.captureCharFrame()).not.toContain("│")
  expect(sidebarWidth()).toBe(60)

  toggle()
  await waitForText(harness.renderer, "Info · alt+←/→")
  expect(sidebarOpen()).toBe(true)
  expect(sidebarWidth()).toBe(60)
  expect(dividerSpan(harness).x).toBe(WIDTH - 60 - 1)
})

test("the shell sidebar on the home screen is right-anchored and draggable", async () => {
  // The first screen a user sees must not differ from a chat: same side, same
  // divider, same one-way drag. Mount the real application shell (no root).
  setSidebarOpen(true)
  current = await mountHeadless(undefined, { width: WIDTH, height: HEIGHT })
  await waitForText(current.renderer, "Info · alt+←/→")

  const divider = dividerSpan(current)
  expect(divider.x).toBe(dividerX(WIDTH))

  // The first click on the freshly mounted shell is consumed by window focus,
  // so warm it up before the drag. Drag in the upper content row: the home
  // screen also paints the consent overlay and the BottomBar over lower rows.
  await current.renderer.mockMouse.click(divider.x, 5)
  await current.renderer.renderOnce()
  await current.renderer.mockMouse.drag(divider.x, 5, WIDTH - MAX_SIDEBAR_WIDTH - 20, 5)
  await current.renderer.renderOnce()
  expect(sidebarWidth()).toBe(MAX_SIDEBAR_WIDTH)
  expect(dividerSpan(current).x).toBe(WIDTH - MAX_SIDEBAR_WIDTH - 1)
})

test("the narrow overlay keeps its width and never resizes", async () => {
  const harness = await mountSession(100)

  // The overlay sidebar is drawn as before; no divider exists in this mode.
  await waitForText(harness.renderer, "Info · alt+←/→")
  expect(sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH)

  // In the overlay there is no divider, so a drag anywhere must not resize.
  await harness.renderer.mockMouse.drag(10, HEIGHT - 5, 90, HEIGHT - 5)
  await harness.renderer.renderOnce()

  expect(sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH)
})
