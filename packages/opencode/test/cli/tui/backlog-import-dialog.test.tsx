/** @jsxImportSource @opentui/solid */
/**
 * The backlog import button must ask WHAT to import before planning work.
 *
 * A flat inbox has one obvious answer, but `docs/backlog/1.12.0/` next to loose
 * files does not: importing everything silently schedules another release. This
 * test mounts the real Home screen, feeds the file API a mixed inbox, clicks the
 * import glyph and asserts the selection menu is rendered.
 */
import { afterEach, expect, test } from "bun:test"
import { Home } from "@/nocowboy/cli/cmd/tui/routes/home"
import { icons } from "@/nocowboy/icons"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createFetch, json } from "../cmd/tui/sync-fixture"
import { locateGlyph, mountHeadless, type HeadlessHarness } from "./headless-harness"

const WIDTH = 130
const HEIGHT = 40

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function inboxFetch() {
  const paths: string[] = []
  const calls = createFetch((url) => {
    if (url.pathname === "/file") {
      const path = url.searchParams.get("path") ?? ""
      paths.push(path)
      if (path === "docs/backlog") {
        return json([
          { name: "README.md", type: "file", path: "docs/backlog/README.md" },
          { name: "loose.md", type: "file", path: "docs/backlog/loose.md" },
          { name: "1.12.0", type: "directory", path: "docs/backlog/1.12.0" },
          { name: "working", type: "directory", path: "docs/backlog/working" },
        ])
      }
      if (path === "docs/backlog/1.12.0") {
        return json([{ name: "release.md", type: "file", path: "docs/backlog/1.12.0/release.md" }])
      }
      return json([])
    }
    if (url.pathname === "/file/content") {
      if (url.searchParams.get("path") === "docs/roadmap.json") {
        return json({ type: "text", content: JSON.stringify({ features: [{ id: "x", status: "planned" }] }) })
      }
      return json({ type: "text", content: "" })
    }
    if (url.pathname === "/file/status") return json([])
    return undefined
  })
  return { ...calls, paths }
}

test("the import glyph opens the backlog selection menu when files and folders coexist", async () => {
  const fetcher = inboxFetch()
  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Home />
      </box>
    ),
    {
      width: WIDTH,
      height: HEIGHT,
      input: { config: createTuiResolvedConfig({ icons: "unicode" }), fetch: fetcher.fetch },
    },
  )
  current = harness

  // Wait until the nested release folder was read, then click. The button is
  // disabled while the listing is unknown, so retry until the menu opens.
  const deadline = Date.now() + 5000
  let frame = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    frame = harness.renderer.captureCharFrame()
    if (frame.includes("What should be added to the roadmap?")) break
    try {
      const target = locateGlyph(harness, icons.fileImport)
      await harness.renderer.mockMouse.click(target.x, target.y)
    } catch {
      // Home is still painting; retry on the next tick.
    }
    await Bun.sleep(20)
  }

  expect(frame).toContain("What should be added to the roadmap?")
  expect(frame).toContain("Everything")
  expect(frame).toContain("Root files only")
  expect(frame).toContain("Folder 1.12.0")
})
