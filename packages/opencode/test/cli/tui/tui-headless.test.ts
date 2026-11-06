/**
 * Level 2 — end-to-end TUI render test on a real pseudo-terminal.
 *
 * The TUI is launched exactly as a user launches it and `@lydell/node-pty`
 * answers the terminal capability queries OpenTUI waits for. A missing PTY or a
 * failed render fails the test; nothing is skipped. The process is captured once
 * for the whole file so the assertions run on the same deterministic frame.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import { resolve } from "node:path"
import { icons } from "@/nocowboy/icons"
import { captureTui, plain, type PtyRender } from "./pty-harness"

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
let frame = ""

beforeAll(async () => {
  // A previous session wrote debug lines to this file on every sidebar mount;
  // deleting it first turns its reappearance into a failure.
  await rm("/tmp/nocowboy-sidebar.log", { force: true })
  render = await captureTui({
    cwd: PROJECT_ROOT,
    command: "bun",
    args: ["run", "--conditions=browser", resolve(PROJECT_ROOT, "src/index.ts")],
    // Readiness must be a rendered frame, not a byte count: under load the
    // TUI can cross 5 KB before the prompt toolbar exists, and the capture then
    // stops on a partial frame. The last toolbar glyph proves the frame is up.
    ready: (output) => {
      const text = plain(output)
      return text.includes("NoCowboy") && text.includes("Database migration complete") && text.includes(icons.paste)
    },
    // A full TUI boot spawns a child app and migrates its DB; under 4-way
    // concurrency 30s is not enough on a loaded machine.
    timeoutMs: 90_000,
  })
  frame = plain(render.output)
}, TEST_TIMEOUT)

afterAll(async () => {
  await render?.stop()
})

test(
  "the TUI starts, migrates the database and renders a frame on a real PTY",
  () => {
    expect(render!.output).toContain("Database migration complete")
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
    const at = (glyph: string) => frame.lastIndexOf(glyph)
    expect(at(icons.lockClosed)).toBeLessThan(at(icons.commit))
    expect(at(icons.commit)).toBeLessThan(at(icons.fileImport))
    expect(at(icons.fileImport)).toBeLessThan(at(icons.flag))
    expect(at(icons.flag)).toBeLessThan(at(icons.attach))
    expect(at(icons.attach)).toBeLessThan(at(icons.paste))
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
