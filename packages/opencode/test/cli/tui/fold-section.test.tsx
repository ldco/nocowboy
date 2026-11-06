/** @jsxImportSource @opentui/solid */
/**
 * One foldable section for every list. A list with ONE item must still show the
 * fold marker — the old `length > 2` rule made short sections unexpandable while
 * the roadmap sections always folded. The marker proves onToggle is wired; the
 * closed render proves the fold actually controls the children.
 */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import { FoldSection } from "@/nocowboy/components/fold-section"
import { icons } from "@/nocowboy/icons"

const THEME = { textMuted: RGBA.fromInts(128, 128, 128) }

async function frame(initialOpen?: boolean) {
  const app = await testRender(
    () => (
      <box width={40} height={4} flexDirection="column">
        <FoldSection title="Background" count={1} theme={THEME} initialOpen={initialOpen}>
          <text>one-row</text>
        </FoldSection>
      </box>
    ),
    { width: 40, height: 4 },
  )
  await app.renderOnce()
  const text = app.captureCharFrame()
  app.renderer.destroy()
  return text
}

test("a one-item section is collapsible and starts open", async () => {
  const open = await frame()
  expect(open).toContain(`${icons.foldOpen} Background · 1`)
  expect(open).toContain("one-row")
})

test("the fold state controls the children", async () => {
  const closed = await frame(false)
  expect(closed).toContain(`${icons.foldClosed} Background · 1`)
  expect(closed).not.toContain("one-row")
})
