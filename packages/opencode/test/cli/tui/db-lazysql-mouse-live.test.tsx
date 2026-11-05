/** @jsxImportSource @opentui/solid */
/**
 * Live mouse path: the real lazysql PTY, the real click bridge. Clicking "New"
 * must open the connection form; clicking "Cancel" must return to the manager.
 * Skipped where lazysql is not installed.
 */
import { afterEach, expect, test } from "bun:test"
import { ScreenProvider } from "@/nocowboy/components/nocowboy-bars"
import { ExternalToolScreen } from "@/nocowboy/components/external-tool-screen"
import { which } from "@/util/which"
import { mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const WIDTH = 110
const HEIGHT = 34
const hasLazysql = Boolean(which("lazysql"))

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const start = rows[y]!.indexOf(needle)
    if (start >= 0) return { x: start + Math.floor(needle.length / 2), y }
  }
  throw new Error(`"${needle}" not found`)
}

test.skipIf(!hasLazysql)(
  "lazysql buttons activate through the click bridge",
  async () => {
    current = await mountHeadless(
      () => (
        <ScreenProvider>
          <ExternalToolScreen screen="db" />
        </ScreenProvider>
      ),
      { width: WIDTH, height: HEIGHT, input: { directory: "/tmp" } },
    )

    const manager = await waitForText(current.renderer, "New", 15000)
    expect(manager).toContain("Quit")
    const newButton = locate(manager, "New")
    await current.renderer.mockMouse.click(newButton.x, newButton.y)

    const form = await waitForText(current.renderer, "Name", 15000)
    expect(form).toContain("Cancel")
    const cancel = locate(form, "Cancel")
    await current.renderer.mockMouse.click(cancel.x, cancel.y)

    const back = await waitForText(current.renderer, "Quit", 15000)
    expect(back).toContain("Connect")
  },
  30000,
)
