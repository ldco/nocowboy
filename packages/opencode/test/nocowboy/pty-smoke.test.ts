/**
 * `nocowboy __smoke-pty` is the release gate that catches a binary which starts
 * but cannot open a terminal. These tests pin its outcome contract (marker or
 * failure, never silence) and prove the CLI path fails on a library `dlopen`
 * rejects instead of reporting success.
 */
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Disp, Exit, Proc } from "../../src/pty/pty"
import { MARKER, ptySmoke } from "../../src/pty/smoke"

const dirs: string[] = []
const pkgRoot = path.resolve(import.meta.dir, "../..")

function tmpdir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pty-smoke-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const noop = (): Disp => ({ dispose() {} })

function fakeProc(hooks: {
  data?: (emit: (chunk: string) => void) => void
  exit?: (emit: (event: Exit) => void) => void
  kill?: () => void
}): Proc {
  return {
    pid: 4242,
    onData(listener) {
      hooks.data?.(listener)
      return noop()
    },
    onExit(listener) {
      hooks.exit?.(listener)
      return noop()
    },
    write() {},
    resize() {},
    kill: hooks.kill ?? (() => {}),
  }
}

describe("pty smoke outcome contract", () => {
  test("a spawn failure is reported, not swallowed", async () => {
    await expect(
      ptySmoke({
        spawn: () => {
          throw new Error("ERR_DLOPEN_FAILED")
        },
      }),
    ).rejects.toThrow(/pty spawn failed: ERR_DLOPEN_FAILED/)
  })

  test("a pty that says nothing fails on the budget", async () => {
    const started = Date.now()
    await expect(ptySmoke({ spawn: () => fakeProc({}), timeoutMs: 40 })).rejects.toThrow(/no marker within 40ms/)
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  test("output without the marker fails even with exit code 0", async () => {
    await expect(
      ptySmoke({
        spawn: () =>
          fakeProc({
            data: (emit) => emit("hello from a broken shell"),
            exit: (emit) => emit({ exitCode: 0 }),
          }),
      }),
    ).rejects.toThrow(/without the marker: hello from a broken shell/)
  })

  test("the marker passes even when the command itself exits nonzero", async () => {
    await ptySmoke({
      spawn: () =>
        fakeProc({
          data: (emit) => emit(`${MARKER}\n`),
          exit: (emit) => emit({ exitCode: 3 }),
        }),
    })
  })

  test("the marker alone passes and the child is killed", async () => {
    let killed = false
    await ptySmoke({
      spawn: () =>
        fakeProc({
          data: (emit) => emit(`noise ${MARKER} noise`),
          kill: () => {
            killed = true
          },
        }),
    })
    expect(killed).toBe(true)
  })

  test("the real pty implementation opens a shell", async () => {
    await ptySmoke({ timeoutMs: 15_000 })
  })
})

describe("nocowboy __smoke-pty", () => {
  async function run(binary: string[], env: Record<string, string | undefined>) {
    const merged: Record<string, string | undefined> = { ...process.env }
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete merged[key]
      else merged[key] = value
    }
    const proc = Bun.spawn(binary, {
      cwd: pkgRoot,
      env: merged,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const [code, out, err] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    return { code, out, err }
  }

  test("a library dlopen rejects makes the command exit non-zero", async () => {
    const root = tmpdir()
    const broken = path.join(root, "librust_pty.so")
    fs.writeFileSync(broken, "not an ELF shared object")
    const result = await run(["bun", "src/index.ts", "__smoke-pty"], { BUN_PTY_LIB: broken })
    expect(result.code).not.toBe(0)
    expect(result.err).toContain("pty-smoke: failed")
  }, 30_000)

  test("a working install reports pty-smoke: ok", async () => {
    const result = await run(["bun", "src/index.ts", "__smoke-pty"], { BUN_PTY_LIB: undefined })
    expect(result.err).not.toContain("pty-smoke: failed")
    expect(result.code).toBe(0)
    expect(result.out).toContain("pty-smoke: ok")
  }, 30_000)
})
