/** @jsxImportSource @opentui/solid */
/**
 * Info-tab spacing regressions.
 *
 * Two separate invariants keep the sidebar readable:
 * - inside one plugin, distinct datapoints (balance vs context window) are
 *   separated by a flex gap;
 * - across `sidebar_content` entries, the host box's gap inserts one blank line.
 *
 * Both are asserted against the rendered frame, not against props.
 */
import { expect, test } from "bun:test"
import { testRender, useRenderer } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import { Sidebar } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
import { setupSlots } from "@/cli/cmd/tui/plugin/slots"
import { ContextSectionView } from "@/nocowboy/cli/cmd/tui/feature-plugins/sidebar/context"
import { mountHeadless, waitForText } from "./headless-harness"

const THEME = {
  text: RGBA.fromInts(255, 255, 255),
  textMuted: RGBA.fromInts(170, 170, 170),
  success: RGBA.fromInts(0, 200, 0),
  warning: RGBA.fromInts(255, 180, 0),
  error: RGBA.fromInts(255, 0, 0),
}

function rows(frame: string): string[] {
  return frame.split("\n").map((row) => row.trimEnd())
}

test("balance and context sections have a blank line between them", async () => {
  const app = await testRender(
    () => (
      <box width={50} height={10} flexDirection="column">
        <ContextSectionView
          balance={{ label: "Balance (DeepSeek)", amount: "$12.00", amountFg: THEME.text }}
          context={{ header: "Контекст · Standard", tokens: "1,000 tokens", percent: "5% used" }}
          theme={THEME}
        />
      </box>
    ),
    { width: 50, height: 10 },
  )

  try {
    await app.renderOnce()
    const frame = rows(app.captureCharFrame())
    // The balance line is clickable, so it carries a trailing pointer icon.
    const balance = frame.findIndex((row) => row.trim().startsWith("Balance (DeepSeek)"))
    expect(balance).toBeGreaterThanOrEqual(0)
    expect(frame[balance + 1]!.trim()).toBe("$12.00 ⟳")
    // One blank row separates the financial block from the context block.
    expect(frame[balance + 2]!.trim()).toBe("")
    expect(frame[balance + 3]!.trim()).toBe("Контекст · Standard")
    expect(frame[balance + 4]!.trim()).toBe("1,000 tokens")
    expect(frame[balance + 5]!.trim()).toBe("5% used")
  } finally {
    app.renderer.destroy()
  }
})

test("adjacent sidebar_content plugins are separated by one blank line", async () => {
  function Root() {
    const renderer = useRenderer()
    const slots = setupSlots({ renderer, theme: {} } as any)
    slots.register({
      id: "spacing-a",
      slots: {
        sidebar_content() {
          return (
            <box>
              <text>Balance (DeepSeek)</text>
              <text>5% used</text>
            </box>
          )
        },
      },
    } as any)
    slots.register({
      id: "spacing-b",
      slots: {
        sidebar_content() {
          return (
            <box>
              <text>Использование токенов</text>
              <text>input 10</text>
            </box>
          )
        },
      },
    } as any)
    return <Sidebar sessionID="ses_harness" />
  }

  const harness = await mountHeadless(
    () => (
      <box width={60} height={40}>
        <Root />
      </box>
    ),
    { width: 60, height: 40 },
  )

  try {
    await waitForText(harness.renderer, "Harness session")
    await Bun.sleep(100)
    await harness.renderer.renderOnce()
    const frame = rows(harness.renderer.captureCharFrame())
    const used = frame.findIndex((row) => row.trim() === "5% used")
    expect(used).toBeGreaterThanOrEqual(0)
    expect(frame[used + 1]!.trim()).toBe("")
    expect(frame[used + 2]!.trim()).toBe("Использование токенов")
  } finally {
    await harness.app.dispose()
  }
})
