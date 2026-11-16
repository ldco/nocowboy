/** @jsxImportSource @opentui/solid */
/**
 * The toolbar import control must reach the server with a person's choice.
 *
 * 2026-11-17: the button answered "does nothing". The path below is the real
 * component tree (toolbar + providers + dialog), the fake server only stands in
 * for HTTP. It pins that a click opens the dialog, a choice mints the approval
 * and exactly one `workspace.import-backlog` command is dispatched.
 */
import { afterEach, expect, test } from "bun:test"
import { icons } from "@/nocowboy/icons"
import { NocowboyToolbar } from "@/nocowboy/components/prompt-toolbar"
import { locateGlyph, mountHeadless, waitForText, type HeadlessHarness } from "../cli/tui/headless-harness"
import { createFetch, json } from "../cli/cmd/tui/sync-fixture"

const WIDTH = 120
const HEIGHT = 14

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

const ROADMAP = JSON.stringify({
  versions: [{ tag: "v1.0.0", description: "x" }],
  features: [{ id: "planned-one", status: "planned" }],
})

function node(name: string, type: "file" | "directory", dir = "docs/backlog") {
  return { name, path: `${dir}/${name}`, absolute: `/repo/${dir}/${name}`, type, ignored: false }
}

test("a click opens the import dialog and dispatches exactly one import command", async () => {
  const commands: string[] = []
  let minted = 0

  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <NocowboyToolbar sessionID="ses_harness" />
      </box>
    ),
    {
      width: WIDTH,
      height: HEIGHT,
      input: {
        backlogApproval: async () => {
          minted++
          return "test-token"
        },
        fetch: createFetch((url) => {
          if (url.pathname === "/file") {
            const p = url.searchParams.get("path")
            if (p === "docs/backlog") return json([node("README.md", "file"), node("1.28.0", "directory")])
            if (p === "docs/backlog/1.28.0") return json([node("a.md", "file", "docs/backlog/1.28.0")])
            return json([])
          }
          if (url.pathname === "/file/content") return json({ type: "text", content: ROADMAP })
          if (url.pathname === "/file/status") return json([])
          if (url.pathname.startsWith("/session/") && url.pathname.endsWith("/command")) {
            commands.push(url.pathname)
            return json({ info: {}, parts: [] })
          }
          return undefined
        }).fetch,
      },
    },
  )
  current = harness

  // The backlog polling must make the control available before the click.
  await waitForText(harness.renderer, icons.fileImport)

  const button = locateGlyph(harness, icons.fileImport)
  await harness.renderer.mockMouse.click(button.x, button.y)
  // The dialog lists the release folder; its label is localized, the unit is not.
  const dialog = await waitForText(harness.renderer, "1.28.0")

  const row = dialog.split("\n").findIndex((line) => line.includes("1.28.0"))
  expect(row).toBeGreaterThanOrEqual(0)
  const column = dialog.split("\n")[row]!.indexOf("1.28.0")
  await harness.renderer.mockMouse.click(column + 1, row)

  const deadline = Date.now() + 3000
  while (commands.length === 0 && Date.now() < deadline) {
    await harness.renderer.renderOnce()
    await Bun.sleep(10)
  }

  expect(minted).toBe(1)
  expect(commands).toHaveLength(1)
})
