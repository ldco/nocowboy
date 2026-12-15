/**
 * Level 2 PTY harness — launches the real TUI on a pseudo-terminal.
 *
 * `@lydell/node-pty` provides the pty; this module answers the terminal
 * capability queries OpenTUI waits for (colors, cursor position, DECRQM,
 * kitty keyboard, pixel size) exactly like a real terminal would. Detection is
 * driven by the rendered frame, never by a fixed sleep, so a missing pty or a
 * broken render fails loudly instead of skipping.
 */
import { createRequire } from "node:module"
import { StringDecoder } from "node:string_decoder"
import { signalProcessTree } from "@/nocowboy/process-tree"
import { Terminal } from "@xterm/headless"
// @ts-expect-error — @lydell/node-pty ships types but its exports map has no
// `types` condition, so TypeScript cannot resolve them (same as src/pty/pty.node.ts).
import type { IPty } from "@lydell/node-pty"

/**
 * Bun compatibility shim for @lydell/node-pty.
 *
 * node-pty wraps the pty master in Node's `tty.ReadStream`. Bun's implementation
 * closes that stream shortly after start, which sends SIGHUP to every child that
 * does not exit immediately (an interpreter, a REPL, the TUI), and Bun's
 * `fs.ReadStream` on the same fd never emits data. The pty itself is fine: we
 * keep node-pty's fork, replace its read stream with a no-op, and read the master
 * fd ourselves. This is the same fd node-pty would read; only the transport is
 * Bun-native.
 */
const require = createRequire(import.meta.url)
const tty = require("tty")
const fs = require("fs")
const { EventEmitter } = require("node:events")

class BunPtyReadStream extends EventEmitter {
  destroyed = false
  constructor(readonly fd: number) {
    super()
  }
  setEncoding() {}
  pause() {}
  resume() {}
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.emit("close")
  }
}

tty.ReadStream = BunPtyReadStream

// @ts-expect-error — see the type import above.
const nodePty = await import("@lydell/node-pty")
const spawn = nodePty.spawn

const QUERY_RE = /\x1b\[[0-9;?]*[a-zA-Z]/g
const OSC_RE = /\x1b\][^\x07]*\x07/g

/** One rendered cell: the characters it shows and the colour they were drawn in. */
export type ScreenCell = {
  char: string
  /** 0xRRGGBB for a truecolor cell, a 0-255 palette index, or -1 for the default. */
  fg: number
}

/**
 * Render the captured PTY stream into a cell grid. A stream is not a screen:
 * redraws repeat glyphs and a `lastIndexOf` over the raw bytes measures the
 * wrong frame. xterm applies the cursor/erase sequences for us.
 *
 * Colours live on the same cells: a test that asserts "this icon is accent, not
 * muted" needs the fg of the exact glyph, which the string form throws away.
 */
export async function screenGrid(output: string, columns = 140, rows = 45): Promise<ScreenCell[][]> {
  const term = new Terminal({ cols: columns, rows, allowProposedApi: true })
  await new Promise<void>((resolve) => term.write(output, () => resolve()))
  const grid: ScreenCell[][] = []
  for (let y = 0; y < rows; y++) {
    const line = term.buffer.active.getLine(y)
    const row: ScreenCell[] = []
    // translateToString() replaces some icon glyphs with U+FFFD; the raw cell
    // chars keep what the TUI actually emitted.
    for (let x = 0; x < (line?.length ?? 0); x++) {
      const cell = line!.getCell(x)
      row.push({ char: cell?.getChars() ?? "", fg: cell?.getFgColor() ?? -1 })
    }
    grid.push(row)
  }
  term.dispose()
  return grid
}

/** The final screen as text (trailing padding trimmed), for content assertions. */
export function screenText(grid: ScreenCell[][]): string {
  return grid.map((row) => row.map((cell) => cell.char).join("").replace(/\s+$/, "")).join("\n")
}

/** Strip ANSI so assertions read the same text a user sees. */
export function plain(frame: string): string {
  return frame.replace(QUERY_RE, "").replace(OSC_RE, "").replace(/\x1b[()][A-Z0-9]/g, "")
}

function respond(data: string): string {
  let out = ""
  if (data.includes("\x1b]10;?")) out += "\x1b]10;rgb:ffff/ffff/ffff\x07"
  if (data.includes("\x1b]11;?")) out += "\x1b]11;rgb:0000/0000/0000\x07"
  for (const match of data.matchAll(/\x1b\]4;(\d+);\?/g)) {
    out += `\x1b]4;${match[1]};rgb:ffff/ffff/ffff\x07`
  }
  out += "\x1b[1;1R".repeat((data.match(/\x1b\[6n/g) ?? []).length)
  for (const match of data.matchAll(/\x1b\[\?(\d+)\$p/g)) {
    // state 2 = recognised but reset; keeps mouse and bracketed paste off so
    // the captured frame stays readable.
    out += `\x1b[?${match[1]};2$y`
  }
  if (data.includes("\x1b[?u")) out += "\x1b[?0u"
  if (data.includes("\x1b[14t")) out += "\x1b[4;800;1200t"
  return out
}

export type PtyRenderOptions = {
  cwd: string
  command: string
  args?: string[]
  env?: Record<string, string | undefined>
  columns?: number
  rows?: number
  /** Frame predicate that marks the app as ready. */
  ready: (frame: string) => boolean
  timeoutMs?: number
  /** Extra output collected after readiness so later frames are complete. */
  settleMs?: number
  /**
   * Resolve at readiness WITHOUT sending the shutdown Ctrl-C. The caller owns
   * the process: it drives the signal under test and calls `stop()` when done.
   * Used by the SIGINT shutdown test, which must observe the app's own cleanup
   * instead of the harness's group kill.
   */
  hold?: boolean
}

export type PtyRender = {
  output: string
  /** Output at the settle deadline, BEFORE the shutdown Ctrl-C. Render this. */
  settledOutput: string
  /** The spawned process pid (`hold` mode needs it to signal the app). */
  pid?: number
  stop: () => Promise<void>
}

type ReadCallback = (data: string) => void

/** Reads a pty master fd until EIO (the child closed the terminal). */
async function readLoop(fd: number, onData: ReadCallback) {
  const buffer = Buffer.alloc(65_536)
  // A read can split a multi-byte UTF-8 glyph (icons are 3-byte codepoints).
  // Decoding each chunk independently turned a split glyph into U+FFFD, so the
  // terminal buffer lost the icon and readiness/toolbar assertions flaked.
  const decoder = new StringDecoder("utf8")
  while (true) {
    const result = await new Promise<{ error?: NodeJS.ErrnoException; read?: number }>((resolve) => {
      fs.read(fd, buffer, 0, buffer.length, null, (error: NodeJS.ErrnoException, read: number) =>
        resolve({ error, read }),
      )
    })
    if (result.error) {
      if (result.error.code === "EAGAIN") {
        await Bun.sleep(5)
        continue
      }
      if (result.error.code === "EIO" || result.error.code === "EBADF") {
        const tail = decoder.end()
        if (tail) onData(tail)
        return
      }
      throw result.error
    }
    if (result.read) onData(decoder.write(buffer.subarray(0, result.read)))
  }
}

/**
 * Runs the TUI once, waits for the ready frame, collects a short settle window
 * and shuts the process down. Throws on timeout — never returns a skipped test.
 */
const live = new Set<number>()
let liveHooked = false
function hookLive() {
  if (liveHooked) return
  liveHooked = true
  // A test killed without afterAll must not leave the TUI/server behind.
  process.on("exit", () => {
    for (const pid of live) signalProcessTree(pid, "SIGKILL")
  })
}

export async function captureTui(options: PtyRenderOptions): Promise<PtyRender> {
  const columns = options.columns ?? 140
  const rows = options.rows ?? 45
  const timeoutMs = options.timeoutMs ?? 30_000
  const settleMs = options.settleMs ?? 750

  const child: IPty = spawn(options.command, options.args ?? [], {
    name: "xterm-256color",
    cols: columns,
    rows,
    cwd: options.cwd,
    env: {
      ...process.env,
      TERM: "xterm-256color",
      COLUMNS: String(columns),
      LINES: String(rows),
      NOCOWBOY_DB: ":memory:",
      COLORTERM: "truecolor", // OpenTUI picks truecolour only from COLORTERM; a real terminal exports it too.
      ...options.env,
    } as Record<string, string>,
  })

  let output = ""
  let stopped = false
  let fdClosed = false
  let resolveReady!: (value: PtyRender) => void
  let rejectReady!: (error: Error) => void
  const ready = new Promise<PtyRender>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })

  const childPid = () => (child as unknown as { pid: number }).pid
  const initialPid = childPid()
  if (initialPid) {
    live.add(initialPid)
    hookLive()
  }
  const childFd = () => (child as unknown as { fd: number }).fd

  // Kill the whole foreground process group, not just the direct child. The
  // direct child is `bun run`, which forks the real TUI; killing only `bun run`
  // left the grandchild holding the pty slave open, so the master read never
  // returned EIO and the readLoop (and the bun test process) spun forever.
  const signalGroup = (signal: NodeJS.Signals) => {
    const pid = childPid()
    if (!pid) return
    try {
      process.kill(-pid, signal)
    } catch {
      try {
        process.kill(pid, signal)
      } catch {
        // already gone
      }
    }
  }

  const stop = async () => {
    if (stopped) return
    stopped = true
    signalGroup("SIGTERM")
    await Bun.sleep(300)
    signalGroup("SIGKILL")
    try {
      child.kill()
    } catch {
      // already exited
    }
    // Close the master so readLoop gets EBADF and returns, even if some
    // descendant survived the group kill and still holds the slave open.
    if (!fdClosed) {
      fdClosed = true
      try {
        fs.closeSync(childFd())
      } catch {
        // already closed
      }
    }
    const pid = childPid()
    if (pid) live.delete(pid)
  }

  const deadline = setTimeout(() => {
    void stop()
    rejectReady(new Error(`TUI did not render a ready frame in ${timeoutMs}ms. Last output:\n${plain(output).slice(-4000)}`))
  }, timeoutMs)

  const onData = (data: string) => {
    output += data
    const replies = respond(data)
    if (replies) {
      try {
        child.write(replies)
      } catch {
        // pty closed
      }
    }
    if (!stopped && options.ready(plain(output))) {
      clearTimeout(deadline)
      if (options.hold) {
        // The caller owns the shutdown: no Ctrl-C, no automatic stop. `stopped`
        // stays false so `stop()` remains usable for cleanup.
        resolveReady({ output, settledOutput: output, pid: childPid(), stop })
        return
      }
      // Let the final frames flush, then resolve with the captured output and
      // tear the process down (graceful Ctrl-C, group kill as fallback).
      setTimeout(() => {
        // Snapshot BEFORE Ctrl-C: the shutdown can clear the screen, and a
        // screen rendered from `output` would then be blank.
        const settledOutput = output
        try {
          child.write("\x03")
        } catch {}
        setTimeout(() => {
          void stop()
          resolveReady({ output, settledOutput, stop })
        }, 100)
      }, settleMs)
    }
  }

  // Bun cannot use node-pty's tty.ReadStream; read the same master fd directly.
  void readLoop((child as unknown as { fd: number }).fd, onData).catch((error) => {
    if (stopped) return
    stopped = true
    clearTimeout(deadline)
    rejectReady(error instanceof Error ? error : new Error(String(error)))
  })

  child.onExit(() => {
    if (!stopped) {
      stopped = true
      clearTimeout(deadline)
      rejectReady(new Error(`TUI exited before a ready frame. Last output:\n${plain(output).slice(-4000)}`))
    }
  })

  return ready
}
