/**
 * Self-check for the pty subsystem, runnable from the shipped binary as
 * `nocowboy __smoke-pty`.
 *
 * `--version` proves the executable starts; it says nothing about whether
 * `bun-pty` could load its Rust library. The 2026-11-18 build shipped a binary
 * whose `dlopen` failed on a `/$bunfs/...` path while `--version` stayed green,
 * so the release installed a product that could not open a terminal. Release
 * builds run this smoke before installing the binary, and it loads the library
 * through the same path the TUI uses — no `BUN_PTY_LIB` prerequisite.
 */
import type { Disp, Opts, Proc } from "./pty"
import { errorMessage } from "../util/error"

export const MARKER = "SMOKE_PTY_OK"

export type SpawnFn = (file: string, args: string[], opts: Opts) => Proc

export type SmokeOptions = {
  /** Defaults to the platform pty implementation (`#pty`). */
  spawn?: SpawnFn
  /** Budget for the child to print the marker and exit. */
  timeoutMs?: number
}

/** A shell that prints the marker and exits: no state, no dependencies. */
function command(): { file: string; args: string[] } {
  if (process.platform === "win32") return { file: "cmd.exe", args: ["/d", "/c", `echo ${MARKER}`] }
  return { file: "/bin/sh", args: ["-c", `printf '${MARKER}\\n'`] }
}

function tail(output: string): string {
  const text = output.trim()
  return text.length > 200 ? `…${text.slice(-200)}` : text
}

/**
 * Spawn a shell inside a pty, wait for the marker, and kill the child. Resolves
 * only when the pty actually produced data; rejects when the native library
 * could not be loaded, the child said nothing, or it exited without the marker.
 */
export async function ptySmoke(opts: SmokeOptions = {}): Promise<void> {
  const spawn = opts.spawn ?? (await import("#pty")).spawn
  const timeoutMs = opts.timeoutMs ?? 10_000
  const { file, args } = command()

  let child: Proc
  try {
    child = spawn(file, args, { name: "xterm-256color", cols: 80, rows: 24 })
  } catch (error) {
    throw new Error(`pty spawn failed: ${errorMessage(error)}`)
  }

  let output = ""
  let timer: ReturnType<typeof setTimeout> | undefined
  let data: Disp | undefined
  let exit: Disp | undefined

  await new Promise<void>((resolve, reject) => {
    let settled = false
    const settle = (error?: Error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      data?.dispose()
      exit?.dispose()
      try {
        child.kill()
      } catch {
        /* the child usually exited on its own after printing the marker */
      }
      if (error) reject(error)
      else resolve()
    }

    timer = setTimeout(() => settle(new Error(`pty produced no marker within ${timeoutMs}ms`)), timeoutMs)
    data = child.onData((chunk) => {
      output += chunk
      if (output.includes(MARKER)) settle()
    })
    exit = child.onExit(({ exitCode }) => {
      // The marker is the whole contract: the shell ran inside a real pty. Its
      // exit code describes the command, not the pty, so a nonzero code after
      // the marker is still a healthy pty.
      if (output.includes(MARKER)) settle()
      else settle(new Error(`pty child exited ${exitCode} without the marker: ${tail(output) || "<no output>"}`))
    })
  })
}
