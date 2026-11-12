/** @jsxImportSource @opentui/solid */
/**
 * One UI system: every counted section header must render with the same fold
 * marker, separator, weight and colour. This test compares the actual rendered
 * spans, so a future "special" header is caught even when the text looks right.
 */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA, TextAttributes } from "@opentui/core"
import { SectionHeader } from "@/nocowboy/components/section-header"
import { icons } from "@/nocowboy/icons"

const THEME = { textMuted: RGBA.fromInts(128, 128, 128) }

async function frameOf() {
  const app = await testRender(
    () => (
      <box width={40} height={5} flexDirection="column">
        <SectionHeader title="Blocked" count={2} collapsed={false} onToggle={() => {}} theme={THEME} />
        <SectionHeader title="Completed" count={198} collapsed={true} onToggle={() => {}} theme={THEME} />
        <SectionHeader
          title="In queue"
          count={5}
          note="v1.29.0"
          collapsed={false}
          onToggle={() => {}}
          theme={THEME}
        />
      </box>
    ),
    { width: 40, height: 5 },
  )
  await app.renderOnce()
  return { app, frame: app.captureSpans() }
}

function spanWith(frame: Awaited<ReturnType<typeof frameOf>>["frame"], text: string) {
  for (const line of frame.lines) {
    for (const span of line.spans) {
      if (span.text.includes(text)) return span
    }
  }
  throw new Error(`span "${text}" not found`)
}

test("blocked and completed use the same header style", async () => {
  const { app, frame } = await frameOf()
  try {
    const blocked = spanWith(frame, "Blocked")
    const completed = spanWith(frame, "Completed")
    expect(blocked.fg.equals(completed.fg)).toBe(true)
    expect(blocked.attributes).toBe(completed.attributes)
    expect(blocked.attributes & TextAttributes.BOLD).toBeTruthy()
  } finally {
    app.renderer.destroy()
  }
})

test("every header uses the fold marker and the same ' · ' separator", async () => {
  const { app } = await frameOf()
  try {
    const text = app.captureCharFrame()
    expect(text).toContain(`${icons.foldOpen} Blocked · 2`)
    expect(text).toContain(`${icons.foldClosed} Completed · 198`)
  } finally {
    app.renderer.destroy()
  }
})

test("a counted section can name the release it belongs to", async () => {
  const { app } = await frameOf()
  try {
    const text = app.captureCharFrame()
    // The release tag is what tells a retagged item apart from leftover work
    // of a closed release; a bare count cannot.
    expect(text).toContain(`${icons.foldOpen} In queue · 5 · v1.29.0`)
  } finally {
    app.renderer.destroy()
  }
})

test("no note means no trailing separator", async () => {
  const app = await testRender(
    () => (
      <box width={40} height={2} flexDirection="column">
        <SectionHeader title="Blocked" count={2} collapsed={false} onToggle={() => {}} theme={THEME} />
      </box>
    ),
    { width: 40, height: 2 },
  )
  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain(`${icons.foldOpen} Blocked · 2`)
    expect(app.captureCharFrame()).not.toContain("· 2 ·")
  } finally {
    app.renderer.destroy()
  }
})
