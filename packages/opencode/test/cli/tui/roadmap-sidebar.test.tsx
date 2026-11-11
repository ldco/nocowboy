/** @jsxImportSource @opentui/solid */
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Sidebar } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
import { RoadmapChecklistView } from "@/nocowboy/plugins/sidebar-roadmap"
import { icons } from "@/nocowboy/icons"
import { createEventSource, directory } from "../cmd/tui/sync-fixture"
import { harnessFetch, locateGlyph, mountHeadless, type HeadlessHarness, waitForText } from "./headless-harness"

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

/** Foreground colour of the cell that renders `glyph`, as "r,g,b,a". */
function spanFg(harness: HeadlessHarness, glyph: string): string {
  for (const line of harness.renderer.captureSpans().lines) {
    for (const span of line.spans) {
      if (span.text.trim() === glyph) return span.fg.toInts().join(",")
    }
  }
  throw new Error(`span "${glyph}" not found in frame:\n${harness.renderer.captureCharFrame()}`)
}

async function waitForFg(
  harness: HeadlessHarness,
  glyph: string,
  other: string,
  equal: boolean,
  timeoutMs = 3000,
) {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    await harness.renderer.renderOnce()
    try {
      const a = spanFg(harness, glyph)
      const b = spanFg(harness, other)
      last = `${glyph}=${a} ${other}=${b}`
      if ((a === b) === equal) return
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
    await Bun.sleep(10)
  }
  throw new Error(`fg condition "${glyph} ${equal ? "==" : "!="} ${other}" not met: ${last}`)
}

function writeRoadmap(features: unknown[]) {
  mkdirSync(path.dirname(ROADMAP), { recursive: true })
  writeFileSync(
    ROADMAP,
    JSON.stringify({ versions: [{ tag: "v1.0.0" }], features }) + "\n",
  )
}

const WORKTREES = path.join(directory, ".nocowboy", "worktrees")

/** A task worktree is a directory with a `.git` marker: the running signal. */
function writeWorktree(id: string) {
  mkdirSync(path.join(WORKTREES, id), { recursive: true })
  writeFileSync(path.join(WORKTREES, id, ".git"), `gitdir: /tmp/repo/.git/worktrees/${id}\n`)
}

function removeWorktree(id: string) {
  rmSync(path.join(WORKTREES, id), { recursive: true, force: true })
}

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
  rmSync(path.join(directory, "docs"), { recursive: true, force: true })
  rmSync(path.join(directory, ".nocowboy"), { recursive: true, force: true })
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
  // pending work parked behind a blocker: it has its own counted section and
  // the four counts reconcile: 1 done + 1 running + 1 queued + 1 blocked = 4.
  expect(frame).toContain("R03-blocked")
  expect(frame).toContain("In progress · 1")
  expect(frame).toContain("Queued · 1")
  expect(frame).toContain("Blocked · 1")
  expect(frame).toContain("1/4")
  expect(frame).toContain("Completed · 1")
  // A blocked row never shows the done glyph, and offers no mark-done action:
  // it cannot be picked up until the blocker is cleared in roadmap.json.
  const blockedLine = frame.split("\n")[locate(frame, "R03-blocked").y]!
  expect(blockedLine).not.toContain(icons.check)
  expect(blockedLine).toContain("!")
  expect(blockedLine).not.toContain(`[${icons.arrowRight}]`)
  // Done items stay inside the collapsed block, not in the active list.
  expect(frame).not.toContain("R04-finished")
})

function auditFetch() {
  const base = harnessFetch()
  const calls = { commands: 0 }
  const fetch = (async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    // `/command` is also the GET that lists available commands; only the
    // session-scoped POST is the audit action.
    if (url.pathname.startsWith("/session/") && url.pathname.endsWith("/command")) calls.commands++
    return base.fetch(input, init)
  }) as typeof globalThis.fetch
  return { calls, fetch }
}

test("mounting the roadmap tab never starts an audit", async () => {
  writeRoadmap([{ id: "R01-review", status: "in_review" }])

  const { calls, fetch } = auditFetch()
  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT, input: { fetch } },
  )

  const frame = await waitForText(current.renderer, "Item review · 1")
  // The tab has no audit control at all: opening it is read-only and the
  // harness owns completion-audit.
  expect(frame).not.toContain("[Audit]")

  // Give the old auto-effect (and any timer it armed) time to fire. Nothing
  // may reach the session command endpoint: opening the tab is read-only.
  const deadline = Date.now() + 1000
  while (Date.now() < deadline) {
    await current.renderer.renderOnce()
    await Bun.sleep(10)
  }
  expect(calls.commands).toBe(0)
})

test("an active roadmap run explains that the audit starts by itself", async () => {
  writeRoadmap([
    { id: "R01-review", status: "merged" },
    { id: "R02-next", status: "planned" },
  ])

  const events = createEventSource()
  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT, input: { events: events.source } },
  )

  await waitForText(current.renderer, "Awaiting completion audit · 1")
  // The run arm says when completion-audit runs: automatically at the end of the run,
  // not after a click. There is no manual control.
  events.emit({
    project: "proj_test",
    payload: {
      type: "session.goal",
      properties: {
        sessionID: "ses_harness",
        goal: {
          condition: "roadmap",
          react: 1,
          maxTurns: Number.MAX_SAFE_INTEGER,
          auto: true,
          roadmap: true,
        },
      },
    },
  } as never)

  const frame = await waitForText(current.renderer, "Completion audit runs automatically at the end of the run.")
  expect(frame).not.toContain("will not start by itself")
})

test("a failed audit keeps its reason visible after the item returns to in_progress", async () => {
  writeRoadmap([
    {
      id: "R01-failed",
      status: "in_progress",
      review: { audit: { ok: false, at: "2026-11-04T20:00:00.000Z", error: "verify failed\nboom" } },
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

  // The review section is gone (the item is back in progress), so the reason
  // must live in the top banner instead of disappearing with it.
  const frame = await waitForText(current.renderer, "boom")
  expect(frame).toContain("R01-failed")
  expect(frame).not.toContain("Item review ·")
})

test("shows every parallel worker as in progress, not only one", async () => {
  writeRoadmap([
    { id: "b-52-cache", status: "planned" },
    { id: "b-53-store", status: "planned" },
    { id: "b-54-types", status: "planned" },
    { id: "b-55-docs", status: "planned" },
    { id: "b-56-next", status: "planned" },
  ])
  for (const id of ["b-52-cache", "b-53-store", "b-54-types", "b-55-docs"]) writeWorktree(id)

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  // The bug: one goal `stage` was highlighted, the other three workers were
  // invisible and the counts did not add up. All four worktrees must render.
  let frame = await waitForText(current.renderer, "In progress · 4")
  for (const id of ["b-52-cache", "b-53-store", "b-54-types", "b-55-docs"]) {
    expect(frame).toContain(id)
  }
  expect(frame).toContain("Queued · 1")
  expect(frame).toContain("b-56-next")

  // Running rows are one contiguous block above the queued section.
  const runningRows = ["b-52-cache", "b-53-store", "b-54-types", "b-55-docs"].map((id) => locate(frame, id).y)
  expect(new Set(runningRows).size).toBe(4)
  const queuedHeader = locate(frame, "Queued · 1").y
  expect(Math.max(...runningRows)).toBeLessThan(queuedHeader)

  // Three distinct visual states: running (spinner), queued (pending glyph),
  // done (glyph in the collapsed block).
  const runningLine = frame.split("\n")[runningRows[0]!]!
  const runningGlyph = runningLine.trimStart()[0]
  expect(["|", "/", "-", "\\"]).toContain(runningGlyph)
  // Running rows show the advance action, never the completed glyph.
  expect(runningLine).not.toContain(icons.check)
  expect(runningLine).toContain(`[${icons.arrowRight}]`)
  const queuedRow = frame.split("\n")[locate(frame, "b-56-next").y]!
  expect(queuedRow).toContain(icons.disconnected)
})

test("section headers never overlap the first row", async () => {
  writeRoadmap([
    { id: "b-52-cache", status: "planned" },
    { id: "b-53-store", status: "planned" },
  ])
  writeWorktree("b-52-cache")

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  const frame = await waitForText(current.renderer, "In progress · 1")
  const rows = frame.split("\n")
  const runningHeader = locate(frame, "In progress · 1").y
  const firstRow = locate(frame, "b-52-cache").y
  const queuedHeader = locate(frame, "Queued · 1").y
  const firstQueued = locate(frame, "b-53-store").y

  // The old glitch interleaved "Up next" with the first title on one line.
  expect(firstRow).toBeGreaterThan(runningHeader)
  expect(rows[runningHeader]).not.toContain("b-52-cache")
  expect(firstQueued).toBeGreaterThan(queuedHeader)
  expect(rows[queuedHeader]).not.toContain("b-53-store")
})

test("a worker starting or finishing syncs into the roadmap live", async () => {
  writeRoadmap([
    { id: "b-52-cache", status: "planned" },
    { id: "b-53-store", status: "planned" },
  ])
  // The watcher attaches only to an existing directory; the poll still covers
  // its creation, but the real-time path needs it present.
  mkdirSync(WORKTREES, { recursive: true })

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  let frame = await waitForText(current.renderer, "Queued · 2")
  expect(frame).not.toContain("In progress ·")

  // A worker picks up b-52: its worktree appears outside this process.
  writeWorktree("b-52-cache")
  frame = await waitForText(current.renderer, "In progress · 1", 3_000)
  expect(frame).toContain("Queued · 1")
  expect(frame).toContain("b-52-cache")

  // The worker finishes: the worktree is gone, the item is back to queued.
  removeWorktree("b-52-cache")
  frame = await waitGone(current, "In progress · 1", 3_000)
  expect(frame).toContain("Queued · 2")
})

test("blocked folds like completed, starts open and is counted separately", async () => {
  writeRoadmap([
    { id: "R01-active", status: "planned" },
    { id: "R02-blocked", status: "blocked" },
  ])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  // Blocked is not queued: it will not be picked up next. Same element as
  // Completed — fold marker + count — and it starts open so blocked work stays
  // visible without a click.
  let frame = await waitForText(current.renderer, "▼ Blocked · 1")
  expect(frame).toContain("R02-blocked")
  expect(frame).toContain("Queued · 1")
  expect(frame).not.toContain("Queued · 2")

  const open = locate(frame, "Blocked · 1")
  await current.renderer.mockMouse.click(open.x, open.y)
  frame = await waitGone(current, "R02-blocked")
  expect(frame).toContain("▶ Blocked · 1")

  const closed = locate(frame, "Blocked · 1")
  await current.renderer.mockMouse.click(closed.x, closed.y)
  frame = await waitForText(current.renderer, "R02-blocked")
  expect(frame).toContain("▼ Blocked · 1")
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

  let frame = await waitForText(current.renderer, "Completed · 1")
  frame = await waitForText(current.renderer, "R01-active")
  expect(frame).not.toContain("R02-finished")

  // Expand the collapsed done block.
  const header = locate(frame, "Completed · 1")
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

test("renders no permanent legend or pointer hints", async () => {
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

  const frame = await waitForText(current.renderer, "R01-active")
  // The five-line legend that used to live in the footer is gone.
  expect(frame).not.toContain("collapse/expand")
  expect(frame).not.toContain("restore hidden")
  expect(frame).not.toContain("click to open")
  expect(frame).not.toContain("Outside the plan")
  // Only the action that a visible row actually offers is named.
  expect(frame).toContain(`[${icons.arrowRight}] mark done`)
  expect(frame).not.toContain(`[${icons.xmark}] hide`)
})

test("renders archived work as a foldable section, not a bare count line", async () => {
  writeRoadmap([
    { id: "OLD-1", status: "abandoned" },
    { id: "OLD-2", status: "removed" },
  ])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  const frame = await waitForText(current.renderer, "No roadmap items")
  // Every counted state is a fold section. Archived work used to be a bare
  // "Archived: 2" line while its tickets were rendered nowhere.
  expect(frame).toContain("Archived — abandoned/removed · 2")
  expect(frame).not.toContain("Archived: 2")
  expect(frame).not.toContain("OLD-1")
  expect(frame).not.toContain("Outside the plan")

  const header = locate(frame, "Archived — abandoned/removed · 2")
  await current.renderer.mockMouse.click(header.x + 1, header.y)
  const expanded = await waitForText(current.renderer, "OLD-1")
  expect(expanded).toContain("OLD-2")
})

test("the progress bar counts archived tickets instead of a false 100%", async () => {
  writeRoadmap([
    { id: "DONE-1", status: "done" },
    { id: "OLD-1", status: "abandoned" },
  ])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <RoadmapChecklistView session_id="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  const frame = await waitForText(current.renderer, "Completed · 1")
  // 1 of 2 real tickets is done. A full green bar over the abandoned one was
  // the false positive this test exists to prevent.
  expect(frame).toContain("1/2")
  expect(frame).toContain("50%")
  expect(frame).not.toContain("100%")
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
  const action = locate(frame, `[${icons.arrowRight}]`)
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

  // The dedicated tab is an icon next to Info; its name lives in the hint line.
  let frame = await waitForText(current.renderer, icons.roadmap)
  const roadmapTab = locateGlyph(current, icons.roadmap)
  await current.renderer.mockMouse.moveTo(roadmapTab.x, roadmapTab.y)
  frame = await waitForText(current.renderer, "Roadmap · alt+←/→")
  await current.renderer.mockMouse.click(roadmapTab.x, roadmapTab.y)
  frame = await waitForText(current.renderer, "R01-active")
  expect(frame).toContain("Completed · 1")

  // Expand the done block and hide a completed row.
  const header = locate(frame, "Completed · 1")
  await current.renderer.mockMouse.click(header.x + 1, header.y)
  frame = await waitForText(current.renderer, "R02-finished")
  const rows = frame.split("\n")
  const doneRow = rows.findIndex((row) => row.includes("R02-finished"))
  await current.renderer.mockMouse.click(rows[doneRow].indexOf("[✕]") + 1, doneRow)
  frame = await waitGone(current, "R02-finished")
  expect(frame).toContain("Show hidden (1)")

  // Leave the tab and come back: the widget stayed mounted, so its view state
  // (hidden rows) is still there.
  const infoTab = locateGlyph(current, icons.info)
  await current.renderer.mockMouse.click(infoTab.x, infoTab.y)
  await waitGone(current, "Show hidden (1)")
  await waitForText(current.renderer, icons.roadmap)
  const back = locateGlyph(current, icons.roadmap)
  await current.renderer.mockMouse.click(back.x, back.y)
  frame = await waitForText(current.renderer, "Show hidden (1)")
  expect(frame).toContain("R01-active")
})

test("all sidebar tab icons fit on one row", async () => {
  writeRoadmap([{ id: "R01-active", status: "planned" }])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Sidebar sessionID="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  const frame = await waitForText(current.renderer, icons.settings)
  const rows = [icons.info, icons.roadmap, icons.history, icons.commands, icons.settings].map(
    (glyph) => locate(frame, glyph).y,
  )
  // One row, never the old "Settings wraps onto its own line" layout.
  expect(new Set(rows).size).toBe(1)
})

test("the roadmap tab is muted when no work is left to plan", async () => {
  writeRoadmap([{ id: "R01-finished", status: "done" }])

  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Sidebar sessionID="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  await waitForText(current.renderer, icons.settings)
  await waitForFg(current, icons.roadmap, icons.settings, false)

  // The same tab at full contrast once there is planned work again.
  await current.app.dispose()
  writeRoadmap([{ id: "R01-active", status: "planned" }])
  current = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Sidebar sessionID="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT },
  )

  await waitForText(current.renderer, icons.settings)
  await waitForFg(current, icons.roadmap, icons.settings, true)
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
  expect(frame).toContain("Queued · 1")
})
