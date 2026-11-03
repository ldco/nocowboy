/** @jsxImportSource @opentui/solid */
/**
 * Persistent action tooltips.
 *
 * The prompt footer must always name an action: a hint after hover, and a hint
 * for the keyboard-focused action after F4. Both are the TUI substitute for a
 * GUI hover tooltip.
 */
import { afterEach, expect, test } from "bun:test"
import { Home } from "@/nocowboy/cli/cmd/tui/routes/home"
import { configureIcons, icons } from "@/nocowboy/icons"
import { resetActionHintState } from "@/nocowboy/components/action-hint"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { locateGlyph, mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const WIDTH = 130
const HEIGHT = 40

let current: HeadlessHarness | undefined

afterEach(async () => {
  resetActionHintState()
  configureIcons("auto")
  await current?.app.dispose()
  current = undefined
})

async function mountHome(config = createTuiResolvedConfig()) {
  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Home />
      </box>
    ),
    { width: WIDTH, height: HEIGHT, input: { config } },
  )
  current = harness
  await waitForText(harness.renderer, "actions — hover an icon for its purpose")
  return harness
}

test("the prompt footer always explains the icon bar", async () => {
  const harness = await mountHome()
  const frame = harness.renderer.captureCharFrame()
  expect(frame).toContain("actions — hover an icon for its purpose")
  expect(frame).toContain("f4")
})

test("hovering an icon shows its action and the hint stays after the pointer leaves", async () => {
  const harness = await mountHome()
  const target = locateGlyph(harness, icons.attach)
  await harness.renderer.mockMouse.moveTo(target.x, target.y)
  await waitForText(harness.renderer, "Attach a file — image or text")

  // Persistence: moving away must not blank the hint bar. A TUI user cannot
  // re-hover something they never learned to aim at.
  await harness.renderer.mockMouse.moveTo(1, 1)
  const settled = await harness.renderer.captureCharFrame()
  expect(settled).toContain("Attach a file — image or text")
})

test("F4 enters action focus, arrows move it, Esc returns to typing", async () => {
  const harness = await mountHome()
  harness.renderer.mockInput.pressKey("F4")
  const first = await waitForText(harness.renderer, "Tab/←/→ select · Enter run · Esc close")
  expect(first).toContain("YOLO off — click to stop asking for permission")

  harness.renderer.mockInput.pressArrow("right")
  const deadline = Date.now() + 2000
  let moved = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    moved = harness.renderer.captureCharFrame()
    if (!moved.includes("YOLO off — click to stop asking for permission")) break
    await Bun.sleep(10)
  }
  expect(moved).not.toContain("YOLO off — click to stop asking for permission")
  expect(moved).toContain("Tab/←/→ select · Enter run · Esc close")

  // Tab is already bound to agent cycling; while action focus is active it must
  // move the action selection instead of switching the agent.
  harness.renderer.mockInput.pressTab()
  const tabDeadline = Date.now() + 2000
  let tabbed = moved
  while (Date.now() < tabDeadline) {
    await harness.renderer.renderOnce()
    tabbed = harness.renderer.captureCharFrame()
    if (tabbed !== moved) break
    await Bun.sleep(10)
  }
  expect(tabbed).not.toBe(moved)
  expect(tabbed).toContain("Tab/←/→ select · Enter run · Esc close")

  harness.renderer.mockInput.pressEscape()
  const back = await waitForText(harness.renderer, "actions — hover an icon for its purpose")
  expect(back).not.toContain("Tab/←/→ select")
})

test("every prompt icon changes the persistent hint bar", async () => {
  const harness = await mountHome()
  const defaultHint = "actions — hover an icon for its purpose"
  // Glyphs unique to the prompt action row. Submit (▶) is unique on Home while
  // the roadmap start button is showing its flag glyph.
  const glyphs = [
    icons.lockClosed,
    icons.commit,
    icons.fileImport,
    icons.flag,
    icons.attach,
    icons.paste,
    icons.reset,
    icons.submit,
    icons.microphone,
  ]
  // Stable hints are asserted verbatim; a disabled launch button shows its
  // reason instead, so those rows only have to prove the bar changed.
  const expected: Partial<Record<string, string>> = {
    [icons.lockClosed]: "YOLO off — click to stop asking for permission",
    [icons.attach]: "Attach a file — image or text",
    [icons.paste]: "Paste from the clipboard — image or text",
    [icons.reset]: "Clear the prompt",
    [icons.submit]: "Send the message",
    [icons.microphone]: "Record voice input — click to start",
  }

  for (const glyph of glyphs) {
    resetActionHintState()
    await harness.renderer.renderOnce()
    expect(harness.renderer.captureCharFrame()).toContain(defaultHint)
    const target = locateGlyph(harness, glyph)
    await harness.renderer.mockMouse.moveTo(target.x, target.y)
    const deadline = Date.now() + 2000
    let frame = ""
    while (Date.now() < deadline) {
      await harness.renderer.renderOnce()
      frame = harness.renderer.captureCharFrame()
      if (!frame.includes(defaultHint)) break
      await Bun.sleep(10)
    }
    expect(frame, `missing tooltip for ${JSON.stringify(glyph)}`).not.toContain(defaultHint)
    if (expected[glyph]) expect(frame).toContain(expected[glyph]!)
  }
})

test("the ascii tier renders the same bar without private-use glyphs", async () => {
  const harness = await mountHome(createTuiResolvedConfig({ icons: "ascii" }))
  const frame = harness.renderer.captureCharFrame()
  for (const glyph of ["[L]", "[C]", "[I]", "[R]", "[+]", "[P]", "[X]", "[>]", "[v]"]) {
    expect(frame, `missing ${glyph}`).toContain(glyph)
  }
  expect(frame).not.toMatch(/[\uE000-\uF8FF]/)

  const target = locateGlyph(harness, icons.attach)
  expect(icons.attach).toBe("[+]")
  await harness.renderer.mockMouse.moveTo(target.x, target.y)
  await waitForText(harness.renderer, "Attach a file — image or text")
})
