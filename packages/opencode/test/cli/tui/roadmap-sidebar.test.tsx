/** @jsxImportSource @opentui/solid */
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Sidebar } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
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

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y].indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

function writeRoadmap(features: unknown[]) {
  mkdirSync(path.dirname(ROADMAP), { recursive: true })
  writeFileSync(
    ROADMAP,
    JSON.stringify({ versions: [{ tag: "v1.0.0" }], features }) + "\n",
  )
}

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
  rmSync(path.join(directory, "docs"), { recursive: true, force: true })
})

test("renders every pending item — blocked included — and collapses only done", async () => {
  writeRoadmap([
    { id: "R01-active", status: "planned" },
    { id: "R02-running", status: "in_progress" },
    { id: "R03-blocked", status: "blocked" },
    { id: "R04-finished", status: "done" },
  ])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  const frame = await waitForText(current.renderer, "Roadmap")
  expect(frame).toContain("R01-active")
  expect(frame).toContain("R02-running")
  // The regression: a non-whitelisted status silently disappeared. Blocked is
  // pending work and must be visible.
  expect(frame).toContain("R03-blocked")
  expect(frame).toContain("Up next · 2")
  expect(frame).toContain("Blocked · 1")
  // Blocked is visible, but it is not active and offers no done action.
  const blockedRow = locate(frame, "R03-blocked")
  expect(frame.split("\n")[blockedRow.y]).not.toContain("[✓]")
  expect(frame).toContain("1/4")
  expect(frame).toContain("Completed 1")
  expect(frame).toContain("[✓]")
  // Done items stay inside the collapsed block, not in the active list.
  expect(frame).not.toContain("R04-finished")
})

test("hide prunes completed rows only and Show hidden restores them", async () => {
  writeRoadmap([
    { id: "R01-active", status: "planned" },
    { id: "R02-finished", status: "done" },
  ])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  let frame = await waitForText(current.renderer, "Completed 1")
  frame = await waitForText(current.renderer, "R01-active")
  expect(frame).not.toContain("R02-finished")

  // Expand the collapsed done block.
  const header = locate(frame, "Completed 1")
  await current.renderer.mockMouse.click(header.x + 1, header.y)
  frame = await waitForText(current.renderer, "R02-finished")

  // Hide that completed row.
  const row = locate(frame, "R02-finished")
  const hide = locate(frame, "[✕]")
  expect(hide.y).toBe(row.y)
  await current.renderer.mockMouse.click(hide.x + 1, hide.y)
  frame = await waitGone(current, "R02-finished")
  expect(frame).toContain("R01-active")
  expect(frame).toContain("Show hidden (1)")

  // Restore the hidden row.
  const restore = locate(frame, "Show hidden (1)")
  await current.renderer.mockMouse.click(restore.x + 1, restore.y)
  frame = await waitForText(current.renderer, "R02-finished")
  expect(frame).not.toContain("Show hidden (1)")
})

test("long titles are truncated and never push the action out of the row", async () => {
  writeRoadmap([
    {
      id: "R01-long",
      title: "A very long roadmap feature title that must not overlap the done action control",
      status: "planned",
    },
  ])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  const frame = await waitForText(current.renderer, "…")
  const row = locate(frame, "A very long roadmap")
  const action = locate(frame, "[✓]")
  expect(action.y).toBe(row.y)
  expect(action.x).toBeGreaterThan(row.x)
})

test("Roadmap is a dedicated tab and its hidden state survives tab switches", async () => {
  writeRoadmap([
    { id: "R01-active", status: "planned" },
    { id: "R02-finished", status: "done" },
  ])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Sidebar sessionID="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  // The dedicated tab exists next to Info.
  let frame = await waitForText(current.renderer, "Roadmap")
  const roadmapTab = locate(frame, "Roadmap")
  await current.renderer.mockMouse.click(roadmapTab.x + 1, roadmapTab.y)
  frame = await waitForText(current.renderer, "R01-active")
  expect(frame).toContain("Completed 1")

  // Expand the done block and hide a completed row.
  const header = locate(frame, "Completed 1")
  await current.renderer.mockMouse.click(header.x + 1, header.y)
  frame = await waitForText(current.renderer, "R02-finished")
  const rows = frame.split("\n")
  const doneRow = rows.findIndex((row) => row.includes("R02-finished"))
  await current.renderer.mockMouse.click(rows[doneRow].indexOf("[✕]") + 1, doneRow)
  frame = await waitGone(current, "R02-finished")
  expect(frame).toContain("Show hidden (1)")

  // Leave the tab and come back: the widget stayed mounted, so its view state
  // (hidden rows) is still there.
  const infoTab = locate(frame, "Info")
  await current.renderer.mockMouse.click(infoTab.x + 1, infoTab.y)
  await waitGone(current, "Show hidden (1)")
  const back = locate(await waitForText(current.renderer, "Roadmap"), "Roadmap")
  await current.renderer.mockMouse.click(back.x + 1, back.y)
  frame = await waitForText(current.renderer, "Show hidden (1)")
  expect(frame).toContain("R01-active")
})

test("roadmap file edits appear live without restarting the TUI", async () => {
  writeRoadmap([{ id: "R01-before", status: "planned" }])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  await waitForText(current.renderer, "R01-before")

  // An external write — an agent, a merge, a human editing roadmap.json — must
  // be picked up by the mounted view. The watcher makes it ~instant; the 2s
  // poll is the fallback.
  writeRoadmap([{ id: "R02-after", status: "planned" }])
  const frame = await waitForText(current.renderer, "R02-after", 2_500)
  expect(frame).not.toContain("R01-before")
  expect(frame).toContain("Up next · 1")
})
