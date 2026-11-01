import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { IconButtonView, type IconButtonTheme } from "@/nocowboy/components/icon-button"

const THEME: IconButtonTheme = {
  text: "#ffffff",
  textMuted: "#aaaaaa",
  backgroundPanel: "#111111",
  border: "#333333",
}

const WIDTH = 40
const HEIGHT = 4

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
      <box width={WIDTH} height={HEIGHT}>
        <IconButtonView icon="@" hint="Finish the roadmap" theme={THEME} onPress={() => {}} />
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
    expect(app.captureCharFrame()).toContain("Finish the roadmap")

    await app.mockMouse.moveTo(WIDTH - 1, HEIGHT - 1)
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
