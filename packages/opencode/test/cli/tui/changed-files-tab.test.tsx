/** @jsxImportSource @opentui/solid */
/**
 * Render tests for the changed-files pieces that survived the sidebar
 * refactor.
 *
 * The full list moved to the Files screen; the Info tab keeps one summary line.
 * These tests render the real component headlessly (same `testRender` harness
 * as `icon-button.test.tsx`) so the summary cannot regress to a static string.
 */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import {
  ChangedFilesSummary,
  changedFileMarker,
  changedFilesSummary,
  toChangedFiles,
  type ChangedFilesTheme,
} from "@/nocowboy/cli/cmd/tui/component/changed-files"

const THEME: ChangedFilesTheme = {
  text: RGBA.fromInts(255, 255, 255),
  textMuted: RGBA.fromInts(170, 170, 170),
  diffAdded: RGBA.fromInts(0, 255, 0),
  diffRemoved: RGBA.fromInts(255, 0, 0),
}

const DIFFS = [
  { file: "src/app.ts", additions: 10, deletions: 2 },
  { file: "src/tui/sidebar.tsx", additions: 5, deletions: 3 },
  { file: "docs/new.md", additions: 3, deletions: 0 },
]

test("legacy diff entries without a file are dropped", () => {
  const files = toChangedFiles([...DIFFS, { additions: 1, deletions: 1 }])
  expect(files.map((file) => file.file)).toEqual(DIFFS.map((diff) => diff.file))
})

test("Info shows one summary line with totals and no file list", async () => {
  expect(changedFilesSummary(DIFFS)).toBe("3 files (+18/-5)")

  const app = await testRender(
    () => (
      <box width={60} height={3}>
        <ChangedFilesSummary files={DIFFS} theme={THEME} />
      </box>
    ),
    { width: 60, height: 3 },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("3 files (+18/-5)")
    // The Info tab must not regress into the long list.
    for (const diff of DIFFS) expect(frame).not.toContain(diff.file)
  } finally {
    app.renderer.destroy()
  }
})

test("git states get distinct ASCII markers", () => {
  expect(changedFileMarker({ status: "added", code: "??" })).toBe("U")
  expect(changedFileMarker({ status: "added", code: "A " })).toBe("A")
  expect(changedFileMarker({ status: "deleted", code: " D" })).toBe("D")
  expect(changedFileMarker({ status: "modified", code: " M" })).toBe("M")
})
