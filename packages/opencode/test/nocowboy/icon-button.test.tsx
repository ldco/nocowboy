import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { IconButtonView, type IconButtonTheme } from "@/nocowboy/components/icon-button"

const THEME: IconButtonTheme = {
  text: "#ffffff",
  textMuted: "#aaaaaa",
  backgroundPanel: "#111111",
  border: "#333333",
}

const WIDTH = 60
const HEIGHT = 6

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y].indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

test("the hint appears above the icon on hover and disappears on mouse-out", async () => {
  const app = await testRender(
    () => (
      // The real toolbar sits on the last row of the prompt bar, inside a
      // one-cell-wide icon column: the tooltip must grow upwards and measure
      // its text independently of that narrow parent.
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <box flexGrow={1} />
        <box flexDirection="row" gap={1}>
          <box flexGrow={1} />
          <IconButtonView icon="@" hint="Finish the roadmap" theme={THEME} onPress={() => {}} />
        </box>
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("Finish the roadmap")

    const icon = locate(app.captureCharFrame(), "@")
    await app.mockMouse.moveTo(icon.x, icon.y)
    await app.renderOnce()
    const hint = locate(app.captureCharFrame(), "Finish the roadmap")
    // Above the icon — below it is the prompt's bottom border, which paints
    // over an absolutely positioned box.
    expect(hint.y).toBeLessThan(icon.y)
    // The whole label, not the first character clamped to the icon width.
    expect(app.captureCharFrame()).toContain("Finish the roadmap")

    await app.mockMouse.moveTo(WIDTH - 1, 0)
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("Finish the roadmap")
  } finally {
    app.renderer.destroy()
  }
})

test("a click runs the action once; a disabled button never does", async () => {
  let presses = 0
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <box flexGrow={1} />
        <box flexDirection="row" gap={1}>
          <box flexGrow={1} />
          <IconButtonView icon="@" hint="Import the backlog" theme={THEME} onPress={() => presses++} />
          <IconButtonView
            icon="#"
            hint="Button action"
            disabledHint="Not available now"
            theme={THEME}
            disabled
            onPress={() => presses++}
          />
        </box>
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    const enabled = locate(app.captureCharFrame(), "@")
    await app.mockMouse.click(enabled.x, enabled.y)
    expect(presses).toBe(1)

    const disabled = locate(app.captureCharFrame(), "#")
    await app.mockMouse.moveTo(disabled.x, disabled.y)
    await app.renderOnce()
    // A disabled button explains WHY it cannot act, instead of promising a click.
    expect(app.captureCharFrame()).toContain("Not available now")
    expect(app.captureCharFrame()).not.toContain("Button action")

    await app.mockMouse.click(disabled.x, disabled.y)
    expect(presses).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("a long hint is clamped to the screen instead of spilling off the left edge", async () => {
  const width = 24
  const hint = "Commit clean — stage all, generate a message, commit"
  const app = await testRender(
    () => (
      <box width={width} height={HEIGHT} flexDirection="column">
        <box flexGrow={1} />
        <box flexDirection="row" gap={1}>
          <box flexGrow={1} />
          <IconButtonView icon="@" hint={hint} theme={THEME} onPress={() => {}} />
        </box>
      </box>
    ),
    { width, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    const icon = locate(app.captureCharFrame(), "@")
    await app.mockMouse.moveTo(icon.x, icon.y)
    await app.renderOnce()
    const frame = app.captureCharFrame()
    // The start and the end of the label fit; the middle is ellipsised.
    expect(frame).toContain("Commit")
    expect(frame).toContain("commit")
    expect(frame).not.toContain(hint)
    for (const row of frame.split("\n").slice(0, HEIGHT)) expect(Bun.stringWidth(row)).toBe(width)
  } finally {
    app.renderer.destroy()
  }
})
