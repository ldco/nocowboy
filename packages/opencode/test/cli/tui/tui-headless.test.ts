/**
 * Level 2 — end-to-end TUI render test on a real pseudo-terminal.
 *
 * The TUI is launched exactly as a user launches it and `@lydell/node-pty`
 * answers the terminal capability queries OpenTUI waits for. A missing PTY or a
 * failed render fails the test; nothing is skipped. The process is captured once
 * for the whole file so the assertions run on the same deterministic frame.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import os from "node:os"
import path, { resolve } from "node:path"
import { icons } from "@/nocowboy/icons"
import { captureTui, plain, screenGrid, screenText, type PtyRender, type ScreenCell } from "./pty-harness"

const TEST_TIMEOUT = 120_000

function findProjectRoot(startDir: string): string {
  let dir = startDir
  while (dir !== "/") {
    if (existsSync(resolve(dir, "package.json"))) return dir
    dir = resolve(dir, "..")
  }
  throw new Error("Cannot find project root")
}
const PROJECT_ROOT = findProjectRoot(import.meta.dirname)

let render: PtyRender | undefined
let grid: ScreenCell[][] = []
let frame = ""

beforeAll(async () => {
  // A previous session wrote debug lines to this file on every sidebar mount;
  // deleting it first turns its reappearance into a failure.
  await rm("/tmp/nocowboy-sidebar.log", { force: true })
  // Start as an onboarded user: the 152-ФЗ consent dialog fires 500ms after
  // mount and would race the readiness frame under load. The onboarding flow
  // has its own coverage; this test is about the rendered UI.
  const state = process.env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state")
  const stateDir = path.join(state, "nocowboy")
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(path.join(stateDir, "kv.json"), JSON.stringify({ consent_152fz: true }) + "\n")
  render = await captureTui({
    cwd: PROJECT_ROOT,
    command: "bun",
    args: ["run", "--conditions=browser", resolve(PROJECT_ROOT, "src/index.ts")],
    // Readiness must be a rendered frame, not a byte count: under load the
    // TUI can cross 5 KB before the prompt toolbar exists. The last toolbar
    // glyph proves the prompt is up. DB migration is NOT part of readiness:
    // when the child attaches to an already-initialized server it is not
    // printed, and JSON migration has its own test.
    ready: (output) => {
      const text = plain(output)
      return /nocowboy/i.test(text) && (text.includes(icons.paste) || text.includes("Ask anything"))
    },
    // A full TUI boot spawns a child app and migrates its DB; under 4-way
    // concurrency 30s is not enough on a loaded machine.
    timeoutMs: 90_000,
  })
  grid = await screenGrid(render.settledOutput, 140, 45)
  frame = screenText(grid)
}, TEST_TIMEOUT)

afterAll(async () => {
  await render?.stop()
})

test(
  "the TUI starts and renders a frame on a real PTY",
  () => {
    // Entered the alternate screen and produced true-color output.
    expect(render!.output).toContain("\x1b[?1049h")
    expect(render!.output).toMatch(/\x1b\[38;2;\d+;\d+;\d+m/)
    expect(frame.length).toBeGreaterThan(100)
    expect(frame).toContain("NoCowboy")
  },
  TEST_TIMEOUT,
)

test(
  "the prompt renders the icon toolbar in order",
  () => {
    // Every toolbar slot is permanent: an unavailable action is disabled with a
    // reason, never removed, so this order is the same on a clean CI checkout
    // and in the developer's tree.
    expect(frame).toContain(icons.lockClosed)
    expect(frame).toContain(icons.commit)
    expect(frame).toContain(icons.fileImport)
    expect(frame).toContain(icons.flag)
    expect(frame).toContain(icons.attach)
    expect(frame).toContain(icons.paste)
    // `frame` is the final rendered screen, so the toolbar is one row: compare
    // the glyph positions inside that row.
    const glyphs = [icons.lockClosed, icons.commit, icons.fileImport, icons.flag, icons.attach, icons.paste]
    const toolbar = [...frame.split("\n")].reverse().find((line) => glyphs.every((glyph) => line.includes(glyph)))
    expect(toolbar, `the prompt toolbar row is rendered. Screen:\n${frame}`).toBeTruthy()
    const at = (glyph: string) => toolbar!.indexOf(glyph)
    expect(at(icons.lockClosed)).toBeLessThan(at(icons.commit))
    expect(at(icons.commit)).toBeLessThan(at(icons.fileImport))
    expect(at(icons.fileImport)).toBeLessThan(at(icons.flag))
    expect(at(icons.flag)).toBeLessThan(at(icons.attach))
    expect(at(icons.attach)).toBeLessThan(at(icons.paste))
  },
  TEST_TIMEOUT,
)

test(
  "the backlog-import icon carries its accent colour, while an action without one stays muted",
  () => {
    // The roadmap flag sets `fg={theme.accent}` and is the reference for the
    // rule; the backlog import must do the same. `commit` never passes an fg,
    // so it is the muted reference in the same row: before the fix the import
    // icon fell back to the same muted colour and this assertion failed.
    const rows = frame.split("\n")
    const glyphs = [icons.lockClosed, icons.commit, icons.fileImport, icons.flag]
    const y = rows.findIndex((line) => glyphs.every((glyph) => line.includes(glyph)))
    expect(y, `the prompt toolbar row is rendered. Screen:\n${frame}`).toBeGreaterThanOrEqual(0)
    const at = (glyph: string) => rows[y]!.indexOf(glyph)
    const commitX = at(icons.commit)
    const importX = at(icons.fileImport)
    expect(grid[y]?.[commitX]?.char).toBe(icons.commit)
    expect(grid[y]?.[importX]?.char).toBe(icons.fileImport)
    // This checkout has importable backlog files (docs/backlog/2.0.0), so the
    // import button is enabled and its glyph must not share commit's muted fg.
    expect(grid[y]![importX]!.fg).not.toBe(grid[y]![commitX]!.fg)
  },
  TEST_TIMEOUT,
)

test(
  "the rendered frame is a real UI, not a blank pty",
  () => {
    expect(render!.output).toContain("\x1b[?1049h")
    expect(render!.output.length).toBeGreaterThan(5_000)
    expect(frame).toContain("NoCowboy")
  },
  TEST_TIMEOUT,
)

test(
  "no fatal startup errors and no left-over debug output",
  () => {
    const combined = render!.output
    const fatal = [
      "TuiConfig context must be used",
      "Keymap not found",
      "require is not defined",
      "appears to be invalid",
      "may have expired",
      "invalid API key",
      "Declaration or statement expected",
      "LSP toggle",
      "toggleLsp called",
    ]
    for (const pattern of fatal) expect(combined).not.toMatch(new RegExp(pattern, "i"))

    expect(combined).not.toContain("SIDEBAR MODULE LOADED")
    expect(existsSync("/tmp/nocowboy-sidebar.log")).toBe(false)
  },
  TEST_TIMEOUT,
)
