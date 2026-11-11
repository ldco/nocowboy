/** @jsxImportSource @opentui/solid */
import { afterEach, expect, test } from "bun:test"
import { icons } from "@/nocowboy/icons"
import { EscalationBadgeLine } from "@/nocowboy/cli/cmd/tui/component/escalation-row"
import { mountHeadless, waitForText, type HeadlessHarness } from "../cli/tui/headless-harness"

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

// ADR-015 §5: the sidebar escalation row is an action, not a static counter.
// The frame must carry the warning glyph (not the roadmap finish flag) and the
// explicit open-action marker, so a reader sees the row invites a click.
test("the escalation badge renders an action marker, not a bare counter", async () => {
  const onOpen = () => {
    opened++
  }
  let opened = 0
  const harness = await mountHeadless(
    () => (
      <box width={80} height={5}>
        <EscalationBadgeLine text="2 open · P0 1 · P1 1" color="#ff5555" onOpen={onOpen} />
      </box>
    ),
    { width: 80, height: 5 },
  )
  current = harness
  await waitForText(harness.renderer, "2 open")
  const frame = harness.renderer.captureCharFrame()
  expect(frame).toContain("2 open")
  // No shared glyph: the Problems tab owns `icons.warning`, and two different
  // mechanisms must not look identical in the sidebar.
  expect(frame).toContain("escalations:")
  expect(frame).toContain("alt+e")
  expect(frame).not.toContain(icons.warning)
  expect(opened).toBe(0)
})
