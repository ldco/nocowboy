/** @jsxImportSource @opentui/solid */
/**
 * Render tests for the changed-files sidebar pieces.
 *
 * The full list used to be a section of the Info tab; it now has its own
 * `changed` tab. These tests render the real components headlessly (same
 * `testRender` harness as `icon-button.test.tsx`) so the split cannot regress
 * to passing static string assertions.
 */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import {
  ChangedFilesSummary,
  ChangedFilesTab,
  changedFileMarker,
  changedFilesSummary,
  toChangedFiles,
  type ChangedFilesTheme,
  type ChangedFile,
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

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y].indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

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

test("the changed tab renders every file with its +add/-del counts", async () => {
  const app = await testRender(
    () => (
      <box width={60} height={10} flexDirection="column">
        <ChangedFilesTab files={DIFFS} theme={THEME} onOpen={() => {}} />
      </box>
    ),
    { width: 60, height: 10 },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    for (const diff of DIFFS) expect(frame).toContain(diff.file)
    expect(frame).toContain("+10")
    expect(frame).toContain("-2")
    expect(frame).toContain("+5")
    expect(frame).toContain("-3")
  } finally {
    app.renderer.destroy()
  }
})

test("clicking a file in the changed tab opens its diff", async () => {
  let opened: ChangedFile | undefined
  const app = await testRender(
    () => (
      <box width={60} height={10} flexDirection="column">
        <ChangedFilesTab files={DIFFS} theme={THEME} onOpen={(file) => (opened = file)} />
      </box>
    ),
    { width: 60, height: 10 },
  )

  try {
    await app.renderOnce()
    const target = locate(app.captureCharFrame(), "src/tui/sidebar.tsx")
    await app.mockMouse.click(target.x + 2, target.y)
    expect(opened?.file).toBe("src/tui/sidebar.tsx")
  } finally {
    app.renderer.destroy()
  }
})

test("the changed tab explains an empty diff instead of rendering nothing", async () => {
  const app = await testRender(
    () => (
      <box width={60} height={4} flexDirection="column">
        <ChangedFilesTab files={[]} theme={THEME} onOpen={() => {}} />
      </box>
    ),
    { width: 60, height: 4 },
  )

  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("No changed files")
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

test("the changed tab marks untracked, added, deleted and modified files", async () => {
  const files: ChangedFile[] = [
    { file: "src/untracked.ts", additions: 1, deletions: 0, status: "added", code: "??" },
    { file: "src/added.ts", additions: 2, deletions: 0, status: "added", code: "A " },
    { file: "src/deleted.ts", additions: 0, deletions: 3, status: "deleted", code: " D" },
    { file: "src/modified.ts", additions: 4, deletions: 1, status: "modified", code: " M" },
  ]
  const app = await testRender(
    () => (
      <box width={60} height={12} flexDirection="column">
        <ChangedFilesTab files={files} theme={THEME} onOpen={() => {}} />
      </box>
    ),
    { width: 60, height: 12 },
  )

  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("U src/untracked.ts")
    expect(frame).toContain("A src/added.ts")
    expect(frame).toContain("D src/deleted.ts")
    expect(frame).toContain("M src/modified.ts")
  } finally {
    app.renderer.destroy()
  }
})
