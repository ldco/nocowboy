/** @jsxImportSource @opentui/solid */
/**
 * Activity tab: the red [stop turn] control must actually reach the server.
 *
 * This is the end-to-end proof for the operator-facing "stop" button: a busy
 * session renders the control, a mouse click issues `session.abort`, and the
 * abort request is observed at the fetch layer. It guards against the 2026-11-05
 * regression where both this button and ESC silently did nothing because the
 * abort path hung on an unbounded runner cancel.
 */
import { afterEach, expect, test } from "bun:test"
import { Sidebar } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
import { icons } from "@/nocowboy/icons"
import { createEventSource, json } from "../cmd/tui/sync-fixture"
import { harnessFetch, locateGlyph, mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const WIDTH = 120
const HEIGHT = 40

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y].indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

test("a busy session shows [stop turn], and clicking it issues session.abort", async () => {
  const events = createEventSource()
  const base = harnessFetch()
  let aborts = 0
  const fetch = (async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname.endsWith("/abort")) {
      aborts++
      return json({})
    }
    return base.fetch(input, init)
  }) as typeof globalThis.fetch

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Sidebar sessionID="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT, input: { fetch, events: events.source } },
  )

  // Wait for the SyncProvider to subscribe (the Info tab shows the loaded
  // session) before publishing a live event; otherwise the emit races the
  // subscription and the harness throws "event source not ready".
  await waitForText(current.renderer, "Harness session")

  // Mark the session busy so the Activity tab's system line shows the stop
  // control. The server publishes this as a live event.
  events.emit({
    directory: "/tmp/harness",
    project: "proj_test",
    payload: {
      type: "session.status",
      properties: { sessionID: "ses_harness", status: { type: "busy" } },
    },
  } as any)

  // Navigate to the Activity tab (the bolt icon) and find the control.
  const tab = locateGlyph(current, icons.bolt)
  await current.renderer.mockMouse.click(tab.x, tab.y)
  const frame = await waitForText(current.renderer, "stop turn")
  expect(frame).toContain("SYSTEM: working")

  const stop = locate(frame, "stop turn")
  await current.renderer.mockMouse.click(stop.x + 1, stop.y)

  const deadline = Date.now() + 3000
  while (aborts === 0 && Date.now() < deadline) {
    await current.renderer.renderOnce()
    await Bun.sleep(10)
  }
  expect(aborts).toBe(1)
})
