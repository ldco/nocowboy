/** @jsxImportSource @opentui/solid */
/**
 * The escalation list is the action behind the sidebar badge (ADR-015 §5).
 *
 * The bug these tests pin: keys never reached it (`useKeyboard` only fires for
 * a focused renderable, and the list has no editor), so Enter fell through to
 * the sidebar's balance binding and replaced the dialog; a mouse click on the
 * backdrop leaked into the controls rendered underneath it.
 */
import { afterEach, expect, test } from "bun:test"
import { onMount } from "solid-js"
import { DialogEscalations } from "@/nocowboy/cli/cmd/tui/component/dialog-escalations"
import { useDialog } from "@tui/ui/dialog"
import type { EscalationView } from "@/nocowboy/cli/cmd/tui/component/escalation-badge"
import { mountHeadless, waitForText, type HeadlessHarness } from "../cli/tui/headless-harness"

const WIDTH = 80
const HEIGHT = 24

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

const open: EscalationView[] = [
  { id: "e-p0", severity: "P0", reason: "root guard is down", target: "human" },
  { id: "e-p2", severity: "P2", reason: "docs drift", target: "backlog" },
]

async function mountList() {
  function Probe() {
    const dialog = useDialog()
    onMount(() => {
      dialog.replace(() => <DialogEscalations escalations={open} />)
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
  await waitForText(harness.renderer, "Open escalations")
  return harness
}

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y].indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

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

test("Enter opens the evidence prompt instead of the balance dashboard", async () => {
  const harness = await mountList()
  harness.renderer.mockInput.pressEnter()
  const frame = await waitForText(harness.renderer, "proof required")
  expect(frame).toContain("Resolve P0")
  // The regression: the sidebar's Enter binding replaced this dialog.
  expect(frame).not.toContain("Provider balances")
  expect(frame).not.toContain("Балансы провайдеров")
})

test("a click on a row selects it and leaves the dialog open", async () => {
  const harness = await mountList()
  const frame = harness.renderer.captureCharFrame()
  const row = locate(frame, "P2 docs drift")
  await harness.renderer.mockMouse.click(row.x + 1, row.y)
  await harness.renderer.renderOnce()
  const after = harness.renderer.captureCharFrame()
  expect(after).toContain("Open escalations")
  expect(after).toContain("P2")
  expect(after).not.toContain("proof required")
})

test("a click on the backdrop closes the dialog and opens nothing else", async () => {
  const harness = await mountList()
  await harness.renderer.mockMouse.click(1, 1)
  const frame = await waitGone(harness, "Open escalations")
  expect(frame).not.toContain("Provider balances")
  expect(frame).not.toContain("Балансы провайдеров")
})

test("escape closes the list", async () => {
  const harness = await mountList()
  harness.renderer.mockInput.pressEscape()
  await waitGone(harness, "Open escalations")
})
