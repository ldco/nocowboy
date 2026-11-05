/** @jsxImportSource @opentui/solid */
/**
 * Mouse-resizable sidebar.
 *
 * The divider sits between the sidebar (left) and the transcript, so the
 * pointer column is exactly the new sidebar width. These tests mount the real
 * Session route (Sidebar + SidebarDivider + row drag handlers) and prove the
 * one-way clamp, the live drag highlight, width preservation across show/hide,
 * and that the narrow overlay never enters resize mode.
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

test("dragging right grows the sidebar to MAX_WIDTH and no further", async () => {
  const harness = await mountColumn()
  const divider = dividerSpan(harness)
  expect(divider.x).toBe(DEFAULT_SIDEBAR_WIDTH)

  await drag(harness, divider.x, WIDTH - 10)

  expect(sidebarWidth()).toBe(MAX_SIDEBAR_WIDTH)
  expect(dividerSpan(harness).x).toBe(MAX_SIDEBAR_WIDTH)

  // A second rightward drag at the ceiling must not move it.
  await drag(harness, MAX_SIDEBAR_WIDTH, WIDTH - 1)
  expect(sidebarWidth()).toBe(MAX_SIDEBAR_WIDTH)
})

test("dragging left clamps at DEFAULT_WIDTH and never narrows the sidebar", async () => {
  const harness = await mountColumn()
  await drag(harness, dividerSpan(harness).x, MAX_SIDEBAR_WIDTH + 20)
  expect(sidebarWidth()).toBe(MAX_SIDEBAR_WIDTH)

  await drag(harness, dividerSpan(harness).x, 5)

  expect(sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH)
  expect(dividerSpan(harness).x).toBe(DEFAULT_SIDEBAR_WIDTH)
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
  await drag(harness, dividerSpan(harness).x, 60)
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
  expect(dividerSpan(harness).x).toBe(60)
})

test("the narrow overlay keeps its width and never resizes", async () => {
  const harness = await mountSession(100)

  // The overlay sidebar is drawn as before; no divider exists in this mode.
  await waitForText(harness.renderer, "Info · alt+←/→")
  expect(sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH)

  await harness.renderer.mockMouse.drag(42, HEIGHT - 5, 90, HEIGHT - 5)
  await harness.renderer.renderOnce()

  expect(sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH)
})
