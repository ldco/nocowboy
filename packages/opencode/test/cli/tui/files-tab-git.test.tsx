/** @jsxImportSource @opentui/solid */
/**
 * The Files tab must read the git working tree, not the session's snapshot diff.
 *
 * A session that never edited a file still has a dirty working tree; the tab
 * used to show "No changed files" in that case because it only looked at
 * `session.diff`. This mounts the real Sidebar against a fake `/vcs/status`
 * endpoint and asserts every git state is rendered and refreshed on reopen.
 */
import { afterEach, expect, test } from "bun:test"
import { Sidebar } from "@/nocowboy/cli/cmd/tui/routes/session/sidebar"
import { icons } from "@/nocowboy/icons"
import { json } from "../cmd/tui/sync-fixture"
import { harnessFetch, locateGlyph, mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const WIDTH = 100
const HEIGHT = 40

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

type Status = {
  file: string
  additions: number
  deletions: number
  status: "added" | "deleted" | "modified"
  code?: string
}

async function mountSidebar(status: Status[]) {
  const base = harnessFetch()
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0]) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === "/vcs/status") return json(status)
    if (url.pathname === "/vcs/diff") return json([])
    return base.fetch(input)
  }) as typeof globalThis.fetch

  const harness = await mountHeadless(
    () => (
      <box width={WIDTH} height={HEIGHT}>
        <Sidebar sessionID="ses_harness" />
      </box>
    ),
    { width: WIDTH, height: HEIGHT, input: { fetch } },
  )
  current = harness
  await waitForText(harness.renderer, "Harness session")
  return harness
}

async function openFilesTab(harness: HeadlessHarness) {
  const target = locateGlyph(harness, icons.files)
  await harness.renderer.mockMouse.click(target.x, target.y)
}

test("the Files tab lists modified, untracked and deleted files from git status", async () => {
  const harness = await mountSidebar([
    { file: "src/app.ts", additions: 10, deletions: 2, status: "modified", code: " M" },
    { file: "docs/new.md", additions: 3, deletions: 0, status: "added", code: "??" },
    { file: "src/old.ts", additions: 0, deletions: 4, status: "deleted", code: " D" },
  ])

  await openFilesTab(harness)
  await waitForText(harness.renderer, "M src/app.ts")
  const frame = harness.renderer.captureCharFrame()
  expect(frame).toContain("M src/app.ts")
  expect(frame).toContain("U docs/new.md")
  expect(frame).toContain("D src/old.ts")
  expect(frame).not.toContain("No changed files")
})

test("reopening the Files tab refetches the working tree", async () => {
  const status: Status[] = [
    { file: "src/app.ts", additions: 1, deletions: 0, status: "modified", code: " M" },
  ]
  const harness = await mountSidebar(status)

  await openFilesTab(harness)
  await waitForText(harness.renderer, "M src/app.ts")

  status.push({ file: "src/added.ts", additions: 2, deletions: 0, status: "added", code: "A " })

  // Leave and come back: the tab-open effect must refetch instead of showing
  // the list captured on the first visit.
  const info = locateGlyph(harness, icons.info)
  await harness.renderer.mockMouse.click(info.x, info.y)
  await waitForText(harness.renderer, "Harness session")
  await openFilesTab(harness)
  await waitForText(harness.renderer, "A src/added.ts")
  expect(harness.renderer.captureCharFrame()).toContain("src/app.ts")
})
