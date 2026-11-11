/** @jsxImportSource @opentui/solid */
import { afterEach, expect, test } from "bun:test"
import { mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function locate(frame: string, needle: string): { x: number; y: number } | undefined {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y].indexOf(needle)
    if (x >= 0) return { x, y }
  }
  return undefined
}

async function waitForGone(harness: HeadlessHarness, needle: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    last = harness.renderer.captureCharFrame()
    if (!last.includes(needle)) return
    await Bun.sleep(10)
  }
  throw new Error(`"${needle}" still rendered after ${timeoutMs}ms; last frame:\n${last}`)
}

/**
 * The "project audit" button is a command-palette action registered on the real
 * app shell. Mounting the real shell (not a component stub) is what proves the
 * action is reachable, not just defined.
 */
test("the command palette exposes the project audit action", async () => {
  const harness = await mountHeadless()
  current = harness

  await waitForText(harness.renderer, "Ask anything")

  // The 152-ФЗ consent dialog fires 500ms after mount when the user has not
  // accepted it yet. It owns the keyboard, so accept it when present; a test
  // environment that already recorded consent simply skips this.
  const consentDeadline = Date.now() + 2000
  let frame = harness.renderer.captureCharFrame()
  while (Date.now() < consentDeadline && !frame.includes("I_agree")) {
    await harness.renderer.renderOnce()
    frame = harness.renderer.captureCharFrame()
    await Bun.sleep(20)
  }
  const agree = locate(frame, "I_agree")
  if (agree) {
    await harness.renderer.mockMouse.click(agree.x + 1, agree.y)
    await waitForGone(harness, "I_agree")
  }

  harness.renderer.mockInput.pressKey("p", { ctrl: true })
  const palette = await waitForText(harness.renderer, "Commands")
  expect(palette).toContain("Run the project audit")
  expect(palette).not.toContain("Full audit")
})
