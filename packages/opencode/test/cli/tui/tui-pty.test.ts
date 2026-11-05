/**
 * TUI runtime test — spawns the real TUI on a pseudo-terminal and asserts the
 * first rendered frame.
 *
 * Hermetic by design: `NOCOWBOY_NO_DAEMON` keeps the TUI on its embedded worker
 * instead of attaching to (or starting) the shared daemon, so the test cannot
 * leak a daemon and cannot race a live session. The harness kills the whole
 * process group on stop and closes the master fd, so this file always
 * terminates even when the render predicate is never satisfied.
 */
import { beforeAll, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { captureTui, plain, type PtyRender } from "./pty-harness"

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
let output = ""
let frame = ""

beforeAll(async () => {
  render = await captureTui({
    cwd: PROJECT_ROOT,
    command: "bun",
    args: ["run", "--conditions=browser", resolve(PROJECT_ROOT, "src/index.ts")],
    env: {
      NOCOWBOY_NO_DAEMON: "1",
      NOCOWBOY_NO_TELEMETRY: "true",
    },
    ready: (text) => text.includes("NoCowboy") && text.length > 5_000,
  })
  output = render.output
  frame = plain(output)
}, 45_000)

test("A1. TUI starts on a pty and renders a full frame", () => {
  expect(output).toContain("\x1b[?1049h") // entered the alternate screen
  expect(output.length).toBeGreaterThan(5_000)
  expect(frame.length).toBeGreaterThan(200)
  expect(output).toMatch(/\x1b\[38;2;\d+;\d+;\d+m/)
})

test("A2. No fatal errors on startup", () => {
  const fatal = [
    "TuiConfig context must be used",
    "Keymap not found",
    "require is not defined",
    "appears to be invalid",
    "may have expired",
    "invalid API key",
    "Declaration or statement expected",
  ]
  for (const p of fatal) expect(output).not.toMatch(new RegExp(p, "i"))
})

test("A3. Brand orange #ff6800 present in rendered output", () => {
  expect(output).toMatch(/\x1b\[38;2;255;104;0m/)
})

test("A4. No debug console.error left in startup output", () => {
  expect(output).not.toContain("LSP toggle")
  expect(output).not.toContain("toggleLsp called")
})
