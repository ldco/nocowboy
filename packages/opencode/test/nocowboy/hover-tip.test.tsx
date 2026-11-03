/** @jsxImportSource @opentui/solid */
/**
 * One hover tooltip shared by every prompt button.
 *
 * The shared primitive must behave the same whether the button is an icon cell
 * or a text glyph: a box above the pointer target with the full label, gone on
 * mouse-out. A button that renders on its own cannot silently keep the old
 * "change a footer line" behaviour.
 */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { HoverTipView, type HoverTipTheme } from "@/nocowboy/components/hover-tip"

const THEME: HoverTipTheme = {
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

test("the shared tooltip appears above the button and disappears on mouse-out", async () => {
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <box flexGrow={1} />
        <box flexDirection="row" gap={1}>
          <box flexGrow={1} />
          <HoverTipView hint="Attach a file" shortcut="ctrl+v" theme={THEME}>
            <text fg={THEME.textMuted} paddingLeft={1} paddingRight={1}>
              @
            </text>
          </HoverTipView>
        </box>
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("Attach a file")

    const icon = locate(app.captureCharFrame(), "@")
    await app.mockMouse.moveTo(icon.x, icon.y)
    await app.renderOnce()
    const hint = locate(app.captureCharFrame(), "Attach a file")
    expect(hint.y).toBeLessThan(icon.y)
    expect(app.captureCharFrame()).toContain("Attach a file (ctrl+v)")

    await app.mockMouse.moveTo(WIDTH - 1, 0)
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("Attach a file")
  } finally {
    app.renderer.destroy()
  }
})

test("a disabled button never runs its action", async () => {
  let presses = 0
  const app = await testRender(
    () => (
      <box width={WIDTH} height={HEIGHT} flexDirection="column">
        <box flexGrow={1} />
        <box flexDirection="row" gap={1}>
          <box flexGrow={1} />
          <HoverTipView hint="Not available now" theme={THEME} disabled onPress={() => presses++}>
            <text fg={THEME.textMuted} paddingLeft={1} paddingRight={1}>
              #
            </text>
          </HoverTipView>
        </box>
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  try {
    await app.renderOnce()
    const icon = locate(app.captureCharFrame(), "#")
    await app.mockMouse.moveTo(icon.x, icon.y)
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("Not available now")
    await app.mockMouse.click(icon.x, icon.y)
    expect(presses).toBe(0)
  } finally {
    app.renderer.destroy()
  }
})
