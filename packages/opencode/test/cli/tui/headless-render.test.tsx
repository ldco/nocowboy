/** @jsxImportSource @opentui/solid */
/**
 * Level 1 — deterministic, in-memory render tests for the TUI.
 *
 * These tests mount the real provider stack and the real sidebar/dialog
 * components through the shared `mountTui` seam, then assert the captured
 * character frame. No TTY, no escape-timing, no intervals: a regression in the
 * render layer changes the frame and fails here before it reaches the PTY test.
 */
import { afterEach, expect, test } from "bun:test"
import { onMount } from "solid-js"
import { Sidebar } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
import { icons } from "@/nocowboy/icons"
import { DialogAlert } from "@tui/ui/dialog-alert"
import { DialogConfirm } from "@tui/ui/dialog-confirm"
import { useDialog } from "@tui/ui/dialog"
import { locateGlyph, mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const WIDTH = 120
const HEIGHT = 40

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

async function waitGone(harness: HeadlessHarness, needle: string, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    last = harness.renderer.captureCharFrame()
    if (!last.includes(needle)) return last
    await Bun.sleep(10)
  }
  throw new Error(`"${needle}" still rendered after ${timeoutMs}ms; last frame:\n${last}`)
}

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y].indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

async function mountSidebar() {
  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Sidebar sessionID="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )
  current = harness
  await waitForText(harness.renderer, "Harness session")
  return harness
}

async function clickTab(harness: HeadlessHarness, icon: string, expected: string) {
  const target = locateGlyph(harness, icon)
  await harness.renderer.mockMouse.click(target.x, target.y)
  return waitForText(harness.renderer, expected)
}

test("the sidebar renders its tab bar and the Info tab in memory", async () => {
  const harness = await mountSidebar()
  const frame = harness.renderer.captureCharFrame()

  // Tabs are icons; the hint line names the active one so the bar stays
  // discoverable without wrapping a long localized label onto a second row.
  for (const icon of [icons.info, icons.roadmap, icons.files, icons.history, icons.commands, icons.settings]) {
    expect(frame).toContain(icon)
  }
  expect(frame).toContain("Info · alt+←/→")
  expect(frame).toContain("Harness session")
  expect(frame).toContain("NoCowboy")
  expect(frame).toContain("/tmp/opencode/packages/opencode")
})

test("every sidebar tab renders its own real content", async () => {
  const harness = await mountSidebar()

  expect(await clickTab(harness, icons.files, "No changed files")).toContain("No changed files")
  expect(await clickTab(harness, icons.history, "Earlier session")).toContain("Earlier session")
  expect(await clickTab(harness, icons.commands, "/review")).toContain("Review the current diff")
  // Settings is a direct config editor now: config sections, not the status rows
  // that moved to Info (see docs/features/settings-config-editor.md).
  const settings = await clickTab(harness, icons.settings, "Model")
  expect(settings).toContain("Agent")
  expect(settings).toContain("Permissions")
})

test("DialogAlert renders multiline content and confirms on click", async () => {
  let confirmed = 0

  function Probe() {
    const dialog = useDialog()
    onMount(() => {
      dialog.replace(() => (
        <DialogAlert title="Harness alert" message={"first line\\nsecond line"} onConfirm={() => confirmed++} />
      ))
    })
    return <box />
  }

  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Probe />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )
  current = harness

  const frame = await waitForText(harness.renderer, "Harness alert")
  expect(frame).toContain("first line")
  expect(frame).toContain("second line")

  const ok = locate(frame, "ok")
  await harness.renderer.mockMouse.click(ok.x + 1, ok.y)
  await waitGone(harness, "Harness alert")
  expect(confirmed).toBe(1)
})

test("DialogConfirm renders its message and cancels on click", async () => {
  let result: "confirm" | "cancel" | undefined

  function Probe() {
    const dialog = useDialog()
    onMount(() => {
      dialog.replace(() => (
        <DialogConfirm
          title="Delete session?"
          message="This cannot be undone."
          onConfirm={() => (result = "confirm")}
          onCancel={() => (result = "cancel")}
        />
      ))
    })
    return <box />
  }

  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Probe />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )
  current = harness

  const frame = await waitForText(harness.renderer, "Delete session?")
  expect(frame).toContain("This cannot be undone.")

  const cancel = locate(frame, "Cancel")
  await harness.renderer.mockMouse.click(cancel.x + 1, cancel.y)
  await waitGone(harness, "Delete session?")
  expect(result).toBe("cancel")
})

