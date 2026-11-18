/**
 * Release gate: a binary that prints its version but cannot open a pty is still
 * broken. The 2026-11-18 build shipped exactly that — bun-pty's `dlopen` failed
 * on a /$bunfs/... path while `--version` stayed green — and the user's install
 * broke. Run the same smoke the product runs, before installing.
 *
 * The smoke runs `nocowboy __smoke-pty` in an isolated HOME: the binary must
 * materialise its own native library from embedded files, and a developer's
 * `BUN_PTY_LIB` must not answer the question for it.
 */
import fs from "fs"
import os from "os"
import path from "path"
import { smokeEnv } from "./smoke-env"

export async function smokePty(binaryPath: string) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nocowboy-pty-"))
  try {
    // An absolute path: the child runs in an isolated HOME, so a relative path
    // would resolve against that cwd instead of the workspace.
    const absolute = path.resolve(binaryPath)
    const env = smokeEnv()
    env.HOME = root
    env.XDG_CACHE_HOME = path.join(root, "cache")
    delete env.BUN_PTY_LIB
    const proc = Bun.spawn([absolute, "__smoke-pty"], {
      cwd: root,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const timer = setTimeout(() => proc.kill(), 30_000)
    const [code, out, err] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    clearTimeout(timer)
    if (code !== 0 || !out.includes("pty-smoke: ok")) {
      throw new Error(`binary could not open a pty (exit ${code}): ${(err || out).trim().slice(-500) || "<no output>"}`)
    }
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true }).catch(() => {})
  }
}
