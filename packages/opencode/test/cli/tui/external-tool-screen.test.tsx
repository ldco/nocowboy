/** @jsxImportSource @opentui/solid */
/**
 * Git / DB / API tabs embed the external TUI inside NoCowboy: the tab header,
 * the tab bar and the rest of the app stay on screen. The DB tab must resolve
 * lazysql, not lazygit, and every key that is not reserved must reach the PTY.
 */
import { afterEach, expect, test } from "bun:test"
import { Match, onMount, Switch } from "solid-js"
import { ScreenProvider, BottomBar, useScreen } from "@/nocowboy/components/nocowboy-bars"
import { ExternalToolScreen } from "@/nocowboy/components/external-tool-screen"
import { EmbeddedTerminal } from "@/nocowboy/components/embedded-terminal"
import type { ToolScreen } from "@/nocowboy/external-tools/presets"
import type { Opts, Proc } from "#pty"
import { t } from "@tui/context/i18n"
import { mountHeadless, waitForText, type HeadlessHarness } from "./headless-harness"

const WIDTH = 100
const HEIGHT = 30

let current: HeadlessHarness | undefined

afterEach(async () => {
  await current?.app.dispose()
  current = undefined
})

function locate(frame: string, needle: string): { x: number; y: number } {
  const rows = frame.split("\n")
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  throw new Error(`"${needle}" not found in frame:\n${frame}`)
}

const installed = (...bins: string[]) => (bin: string) =>
  bins.includes(bin) ? `/usr/bin/${bin}` : undefined

type Fake = {
  spawn: (file: string, args: string[], opts: Opts) => Proc
  writes: string[]
  exit: (code: number) => void
  spawned: string[]
}

function fake(output: Record<string, string>): Fake {
  const writes: string[] = []
  const spawned: string[] = []
  let exitListener: ((event: { exitCode: number }) => void) | undefined

  const proc = (id: string): Proc => ({
    pid: 1,
    onData(listener) {
      queueMicrotask(() => listener(output[id] ?? `${id} ready`))
      return { dispose() {} }
    },
    onExit(listener) {
      exitListener = listener
      return { dispose() {} }
    },
    write(data) {
      writes.push(data)
    },
    resize() {},
    kill() {},
  })

  return {
    spawn(file: string) {
      const id = file.split("/").at(-1) ?? file
      spawned.push(id)
      return proc(id)
    },
    writes,
    spawned,
    exit(code) {
      exitListener?.({ exitCode: code })
    },
  }
}

function Harness(props: {
  screen: ToolScreen
  lookup: (bin: string) => string | undefined
  spawn: Fake["spawn"]
}) {
  const screen = useScreen()
  onMount(() => screen.setScreen(props.screen))
  const external = (which: ToolScreen) => (
    <ExternalToolScreen screen={which} lookup={props.lookup} spawn={props.spawn} />
  )
  return (
    <box flexDirection="column" width={WIDTH} height={HEIGHT}>
      <Switch fallback={<text>placeholder</text>}>
        <Match when={screen.screen() === "chat"}>
          <text>CHAT</text>
        </Match>
        <Match when={screen.screen() === "git"}>{external("git")}</Match>
        <Match when={screen.screen() === "db"}>{external("db")}</Match>
        <Match when={screen.screen() === "api"}>{external("api")}</Match>
      </Switch>
      <BottomBar />
    </box>
  )
}

async function mount(
  screen: ToolScreen,
  opts: { lookup?: (bin: string) => string | undefined; spawn?: Fake } = {},
) {
  const lookup = opts.lookup ?? installed("lazygit", "lazysql")
  const pty = opts.spawn ?? fake({})
  current = await mountHeadless(
    () => (
      <ScreenProvider>
        <Harness screen={screen} lookup={lookup} spawn={pty.spawn} />
      </ScreenProvider>
    ),
    { width: WIDTH, height: HEIGHT },
  )
  return { harness: current, pty }
}

test("the DB tab embeds lazysql and never runs lazygit", async () => {
  const pty = fake({ lazygit: "GIT-TUI", lazysql: "DB-TUI" })
  const { harness } = await mount("db", { spawn: pty, lookup: installed("lazygit", "lazysql") })
  const frame = await waitForText(harness.renderer, "DB-TUI")
  expect(frame).toContain("lazysql")
  expect(frame).not.toContain("GIT-TUI")
  expect(pty.spawned).toEqual(["lazysql"])
  // The NoCowboy chrome is still there: the tab bar stays visible.
  expect(frame).toContain(t("screen.chat"))
})

test("the Git tab embeds lazygit", async () => {
  const pty = fake({ lazygit: "GIT-TUI" })
  const { harness } = await mount("git", { spawn: pty })
  const frame = await waitForText(harness.renderer, "GIT-TUI")
  expect(frame).toContain("lazygit")
  expect(frame).not.toContain("DB-TUI")
})

test("keys go to the PTY, not to the agent keymap", async () => {
  const pty = fake({ lazysql: "DB-TUI" })
  const { harness } = await mount("db", { spawn: pty })
  await waitForText(harness.renderer, "DB-TUI")
  await harness.renderer.mockInput.pressTab()
  await harness.renderer.mockInput.pressEnter()
  await harness.renderer.renderOnce()
  expect(pty.writes).toContain("\t")
  expect(pty.writes).toContain("\r")
})

test("Ctrl+\\ returns to the tabs and stops the child", async () => {
  const pty = fake({ lazygit: "GIT-TUI" })
  const { harness } = await mount("git", { spawn: pty })
  await waitForText(harness.renderer, "GIT-TUI")
  harness.renderer.mockInput.pressKey("\\", { ctrl: true })
  const frame = await waitForText(harness.renderer, "CHAT")
  expect(frame).toContain("CHAT")
})

test("a missing tool shows the install command and starts no PTY", async () => {
  const pty = fake({})
  const { harness } = await mount("api", { spawn: pty, lookup: installed() })
  const frame = await waitForText(harness.renderer, "posting")
  expect(frame).toContain("posting")
  expect(frame).toContain("Apache-2.0")
  expect(frame).toContain(t("external.install"))
  expect(pty.spawned).toEqual([])
})

test("clicking the DB tab swaps the embedded terminal", async () => {
  const pty = fake({ lazygit: "GIT-TUI", lazysql: "DB-TUI" })
  const { harness } = await mount("git", { spawn: pty })
  await waitForText(harness.renderer, "GIT-TUI")
  const button = locate(harness.renderer.captureCharFrame(), t("screen.db"))
  await harness.renderer.mockMouse.click(button.x, button.y)
  const frame = await waitForText(harness.renderer, "DB-TUI")
  expect(frame).toContain("lazysql")
  expect(frame).not.toContain("GIT-TUI")
})

test("mouse clicks inside the embedded terminal become SGR reports", async () => {
  const pty = fake({ lazysql: "DB-TUI\x1b[?1000h\x1b[?1002h\x1b[?1006h" })
  const { harness } = await mount("db", { spawn: pty })
  await waitForText(harness.renderer, "DB-TUI")
  await harness.renderer.mockMouse.click(10, 6)
  await harness.renderer.renderOnce()
  const mouse = pty.writes.filter((write) => write.startsWith("\x1b[<"))
  expect(mouse.length).toBeGreaterThan(0)
  expect(mouse.at(-1)).toMatch(/^\x1b\[<0;\d+;\d+[Mm]$/)
})

test("a clickKey bridge turns a terminal click into a shortcut after the mouse event", async () => {
  const pty = fake({ lazysql: "DB-TUI\x1b[?1000h\x1b[?1002h\x1b[?1006h" })
  current = await mountHeadless(
    () => (
      <EmbeddedTerminal
        command="/usr/bin/lazysql"
        args={[]}
        cwd="/tmp"
        spawn={pty.spawn}
        clickKey={() => "n"}
      />
    ),
    { width: 80, height: 24 },
  )
  await waitForText(current.renderer, "DB-TUI")
  await current.renderer.mockMouse.click(10, 6)
  await Bun.sleep(200)
  await current.renderer.renderOnce()
  expect(pty.writes).toContain("n")
})

test("wheel events reach the embedded terminal", async () => {
  const pty = fake({ lazysql: "DB-TUI\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h" })
  current = await mountHeadless(
    () => (
      <EmbeddedTerminal command="/usr/bin/lazysql" args={[]} cwd="/tmp" spawn={pty.spawn} />
    ),
    { width: 80, height: 24 },
  )
  await waitForText(current.renderer, "DB-TUI")
  await current.renderer.mockMouse.scroll(10, 6, "down")
  await current.renderer.renderOnce()
  expect(pty.writes.some((write) => write.startsWith("\x1b[<65"))).toBe(true)
})

test("wheelKeys maps wheel down to the down arrow", async () => {
  const pty = fake({ lazysql: "DB-TUI\x1b[?1000h\x1b[?1002h\x1b[?1006h" })
  current = await mountHeadless(
    () => (
      <EmbeddedTerminal
        command="/usr/bin/lazysql"
        args={[]}
        cwd="/tmp"
        spawn={pty.spawn}
        wheelKeys
      />
    ),
    { width: 80, height: 24 },
  )
  await waitForText(current.renderer, "DB-TUI")
  await current.renderer.mockMouse.scroll(10, 6, "down")
  await current.renderer.renderOnce()
  expect(pty.writes).toContain("\x1b[B")
})
