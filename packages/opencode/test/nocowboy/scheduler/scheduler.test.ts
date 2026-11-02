import { afterEach, describe, expect, test } from "bun:test"
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import {
  add,
  cancel,
  formatList,
  get,
  list,
  parseDuration,
  tick,
} from "../../../src/nocowboy/scheduler"
import type { Runner } from "../../../src/nocowboy/scheduler"
import { defaultRunner } from "../../../src/nocowboy/scheduler/runner"

const roots: string[] = []

async function root(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nocowboy-schedule-test-"))
  roots.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const BASE = Date.parse("2026-01-01T00:00:00.000Z")

function countingRunner() {
  const calls: string[] = []
  const runner: Runner = async (task) => {
    calls.push(task.id)
    return { exitCode: 0, output: "ok" }
  }
  return { calls, runner }
}

describe("scheduler exactly-once", () => {
  test("two scheduler instances racing on one data dir fire a due task once", async () => {
    const dir = await root()
    const { calls, runner } = countingRunner()
    const task = await add({ inMs: 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE })

    const due = BASE + 1_000
    const [a, b] = await Promise.all([
      tick({ root: dir, now: () => due, runner }),
      tick({ root: dir, now: () => due, runner }),
    ])

    expect(calls).toEqual([task.id])
    expect(a.fired.length + b.fired.length).toBe(1)

    // A later tick sees the one-shot as completed; it can never fire again.
    const again = await tick({ root: dir, now: () => due + 60_000, runner })
    expect(again.fired).toEqual([])
    expect((await get(task.id, { root: dir }))?.status).toBe("completed")
  }, 20_000)

  test("a cron task fires once per due instant and advances nextRunAt", async () => {
    const dir = await root()
    const { calls, runner } = countingRunner()
    const now = Date.parse("2026-01-01T00:00:30.000Z")
    const task = await add({ cron: "*/5 * * * *", commandKind: "shell", command: "true" }, { root: dir, now: () => now })
    expect(new Date(task.nextRunAt!).toISOString()).toBe("2026-01-01T00:05:00.000Z")

    const due = task.nextRunAt!
    const [a, b] = await Promise.all([
      tick({ root: dir, now: () => due, runner }),
      tick({ root: dir, now: () => due, runner }),
    ])
    expect(calls.length).toBe(1)
    expect(a.fired.length + b.fired.length).toBe(1)

    const stored = await get(task.id, { root: dir })
    expect(new Date(stored!.nextRunAt!).toISOString()).toBe("2026-01-01T00:10:00.000Z")
    expect(stored!.lastExitCode).toBe(0)
    expect(stored!.lastStatus).toBe("completed")
  }, 20_000)

  test("a second OS process cannot fire an already-claimed task", async () => {
    const dir = await root()
    const marker = path.join(dir, "fired.log")
    const task = await add({ inMs: 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE })
    const due = BASE + 1_000
    const fixture = path.resolve(import.meta.dir, "../../fixture/scheduler/tick.ts")
    const env = {
      ...process.env,
      SCHEDULE_ROOT: dir,
      SCHEDULE_DUE: String(due),
      SCHEDULE_MARKER: marker,
    }
    const children = [0, 1].map(() => Bun.spawn([process.execPath, fixture], { env, stdout: "pipe", stderr: "pipe" }))
    const codes = await Promise.all(children.map((child) => child.exited))
    expect(codes).toEqual([0, 0])

    const lines = (await readFile(marker, "utf8")).trim().split("\n").filter(Boolean)
    expect(lines).toEqual(["fired"])
    expect((await get(task.id, { root: dir }))?.status).toBe("completed")
    expect((await get(task.id, { root: dir }))?.lastExitCode).toBe(0)
  }, 30_000)
})

describe("scheduler cancellation", () => {
  test("a cancelled task never fires later — including from another store instance", async () => {
    const dir = await root()
    const { calls, runner } = countingRunner()
    const task = await add({ inMs: 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE })
    await cancel(task.id, { root: dir, now: () => BASE })

    const result = await tick({ root: dir, now: () => BASE + 10_000, runner })
    expect(result.fired).toEqual([])
    expect(calls).toEqual([])
    expect((await get(task.id, { root: dir }))?.status).toBe("cancelled")
  })

  test("cancellation is durable for a second process", async () => {
    const dir = await root()
    const marker = path.join(dir, "fired.log")
    const task = await add({ inMs: 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE })
    await cancel(task.id, { root: dir, now: () => BASE })

    const fixture = path.resolve(import.meta.dir, "../../fixture/scheduler/tick.ts")
    const child = Bun.spawn([process.execPath, fixture], {
      env: {
        ...process.env,
        SCHEDULE_ROOT: dir,
        SCHEDULE_DUE: String(BASE + 10_000),
        SCHEDULE_MARKER: marker,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(await child.exited).toBe(0)
    await expect(readFile(marker, "utf8")).rejects.toThrow()
    expect((await get(task.id, { root: dir }))?.status).toBe("cancelled")
  }, 20_000)

  test("cancel between claim and start aborts the run before it executes", async () => {
    const dir = await root()
    const marker: string[] = []
    let entered!: () => void
    let release!: () => void
    const enteredP = new Promise<void>((resolve) => {
      entered = resolve
    })
    const releaseP = new Promise<void>((resolve) => {
      release = resolve
    })
    const task = await add({ inMs: 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE })
    const due = BASE + 1_000
    const ticking = tick({
      root: dir,
      now: () => due,
      executor: (_task, _run, ctx) =>
        Effect.promise(async () => {
          entered()
          await releaseP
          if (ctx.signal.aborted) return { exitCode: 130, cancelled: true, error: "cancelled" }
          marker.push("ran")
          return { exitCode: 0 }
        }),
    })
    await enteredP
    // The claim registered its abort hook before releasing the lock, so this
    // cancel reaches the pending run.
    await cancel(task.id, { root: dir, now: () => due })
    release()
    const result = await ticking

    expect(marker).toEqual([])
    expect(result.fired[0]).toMatchObject({ taskID: task.id, status: "cancelled", exitCode: 130 })
    expect((await get(task.id, { root: dir }))?.status).toBe("cancelled")
  }, 20_000)

  test("cancelling a running task records cancelled with exit code 130", async () => {
    const dir = await root()
    let started!: () => void
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    const runner: Runner = (_task, signal) =>
      new Promise((resolve) => {
        started()
        signal.addEventListener("abort", () => resolve({ exitCode: 130, cancelled: true, error: "cancelled" }))
      })
    const task = await add({ inMs: 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE })
    const due = BASE + 1_000
    const ticking = tick({ root: dir, now: () => due, runner })
    await running
    await cancel(task.id, { root: dir, now: () => due })
    const result = await ticking

    expect(result.fired[0]).toMatchObject({ taskID: task.id, status: "cancelled", exitCode: 130 })
    const stored = await get(task.id, { root: dir })
    expect(stored?.status).toBe("cancelled")
    expect(stored?.lastStatus).toBe("cancelled")
    expect(stored?.lastExitCode).toBe(130)
  }, 20_000)
})

describe("scheduler exit codes and list", () => {
  test("a failing shell command preserves its real exit code", async () => {
    const dir = await root()
    const task = await add({ inMs: 1_000, commandKind: "shell", command: "exit 7" }, { root: dir, now: () => BASE })
    const due = BASE + 1_000
    const result = await tick({ root: dir, now: () => due, runner: defaultRunner })

    expect(result.fired[0]).toMatchObject({ taskID: task.id, status: "error", exitCode: 7 })
    const stored = await get(task.id, { root: dir })
    expect(stored?.lastExitCode).toBe(7)
    expect(stored?.lastStatus).toBe("error")
    const output = formatList(await list({ root: dir }))
    expect(output).toContain(task.id)
    expect(output).toContain("error")
    expect(output).toContain("7")
  }, 20_000)

  test("a missing command is an honest 127 error, not a silent no-op", async () => {
    const dir = await root()
    const task = await add(
      { inMs: 1_000, commandKind: "shell", command: "definitely-not-a-real-command-nocowboy" },
      { root: dir, now: () => BASE },
    )
    await tick({ root: dir, now: () => BASE + 1_000, runner: defaultRunner })
    const stored = await get(task.id, { root: dir })
    expect(stored?.lastExitCode).toBe(127)
    expect(stored?.lastStatus).toBe("error")
    expect(stored?.runs.at(-1)?.error).toBeTruthy()
  }, 20_000)

  test("list shows status and exit for success", async () => {
    const dir = await root()
    const task = await add({ inMs: 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE })
    await tick({ root: dir, now: () => BASE + 1_000, runner: defaultRunner })
    const output = formatList(await list({ root: dir }))
    expect(output).toContain("ID  KIND")
    expect(output).toContain(task.id)
    expect(output).toContain("completed")
    expect(output).toContain("0")
  }, 20_000)

  test("rejects ambiguous schedules and bad durations with honest errors", async () => {
    const dir = await root()
    await expect(add({ commandKind: "shell", command: "true" }, { root: dir })).rejects.toThrow(/exactly one schedule/)
    await expect(
      add({ inMs: 1_000, at: BASE + 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE }),
    ).rejects.toThrow(/exactly one schedule/)
    await expect(
      add({ at: BASE - 1_000, commandKind: "shell", command: "true" }, { root: dir, now: () => BASE }),
    ).rejects.toThrow(/in the past/)
    await expect(
      add({ cron: "0 0 30 2 *", commandKind: "shell", command: "true" }, { root: dir, now: () => BASE }),
    ).rejects.toThrow(/never matches/)
    expect(() => parseDuration("5")).toThrow(/no unit/)
    expect(parseDuration("1h30m")).toBe(5_400_000)
  })
})
