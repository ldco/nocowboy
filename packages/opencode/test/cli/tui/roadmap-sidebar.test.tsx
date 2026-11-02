/** @jsxImportSource @opentui/solid */
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { TuiPluginApi } from "@nocowboy/plugin/tui"
import { RoadmapChecklistView } from "@/nocowboy/plugins/sidebar-roadmap"
import { directory } from "../cmd/tui/sync-fixture"
import { mountHeadless, type HeadlessHarness, waitForText } from "./headless-harness"

const WIDTH = 100
const HEIGHT = 40
const ROADMAP = path.join(directory, "docs", "roadmap.json")

let current: HeadlessHarness | undefined

async function waitGone(harness: HeadlessHarness, needle: string, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    last = harness.renderer.captureCharFrame()
    if (!last.includes(needle)) return last
    await Bun.sleep(10)
  }
  throw new Error(`"${needle}" still rendered after ${timeoutMs}ms; last frame:\n${last}`)
}

/** The widget only touches theme colours and the two ui helpers. */
const api = {
  theme: {
    current: {
      text: "#ffffff",
      textMuted: "#888888",
      warning: "#ffff00",
      success: "#00ff00",
    },
  },
  ui: {
    dialog: {
      replace() {},
      clear() {},
      setSize() {},
      size: "medium",
      depth: 0,
      open: false,
    },
    toast() {},
  },
} as unknown as TuiPluginApi

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
  rmSync(path.join(directory, "docs"), { recursive: true, force: true })
})

test("renders active items with explicit actions and hides done behind the collapsed block", async () => {
  mkdirSync(path.dirname(ROADMAP), { recursive: true })
  writeFileSync(
    ROADMAP,
    JSON.stringify({
      versions: [{ tag: "v1.0.0" }],
      features: [
        { id: "R01-active", status: "planned" },
        { id: "R02-running", status: "in_progress" },
        { id: "R03-finished", status: "done" },
      ],
    }) + "\n",
  )

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView api={api} session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  const frame = await waitForText(current.renderer, "Roadmap")
  expect(frame).toContain("R01-active")
  expect(frame).toContain("R02-running")
  expect(frame).toContain("✓ done")
  expect(frame).toContain("✕ hide")
  expect(frame).toContain("▸ ✓ done 1")
  // Done items stay inside the collapsed block, not in the active list.
  expect(frame).not.toContain("R03-finished")
})

test("hide removes a row from the view only", async () => {
  mkdirSync(path.dirname(ROADMAP), { recursive: true })
  writeFileSync(
    ROADMAP,
    JSON.stringify({
      versions: [{ tag: "v1.0.0" }],
      features: [
        { id: "R01-active", status: "planned" },
        { id: "R02-running", status: "in_progress" },
      ],
    }) + "\n",
  )

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView api={api} session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  const frame = await waitForText(current.renderer, "R01-active")
  const rows = frame.split("\n")
  const y = rows.findIndex((row) => row.includes("R01-active"))
  const x = rows[y].indexOf("✕ hide")
  await current.renderer.mockMouse.click(x + 1, y)

  const after = await waitGone(current, "R01-active")
  expect(after).toContain("R02-running")
})
