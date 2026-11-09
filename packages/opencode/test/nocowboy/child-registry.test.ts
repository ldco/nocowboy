import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  childRegistryDir,
  killOwnedChildren,
  reapOrphanedChildren,
  registerChild,
  unregisterChild,
} from "../../src/nocowboy/child-registry"
import { processAlive, processStartTime } from "../../src/nocowboy/process-tree"

// A detached command group outlives a crashed harness: the reaper must stop it
// when the recorded owner is provably dead, and must never touch the child of a
// live owner (killing a running session's worktree runner would corrupt it).

const saved = process.env["NOCOWBOY_CHILD_REGISTRY_DIR"]
let dir: string
const spawned: number[] = []

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "nocowboy-children-"))
  process.env["NOCOWBOY_CHILD_REGISTRY_DIR"] = dir
})

afterEach(async () => {
  for (const pgid of spawned.splice(0)) {
    try {
      process.kill(-pgid, "SIGKILL")
    } catch {
      try {
        process.kill(pgid, "SIGKILL")
      } catch {
        // Already gone.
      }
    }
  }
  if (saved === undefined) delete process.env["NOCOWBOY_CHILD_REGISTRY_DIR"]
  else process.env["NOCOWBOY_CHILD_REGISTRY_DIR"] = saved
  rmSync(dir, { recursive: true, force: true })
})

function spawnGroup(): number {
  const proc = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore", detached: true })
  spawned.push(proc.pid)
  return proc.pid
}

test("a child of a live owner is left alone", async () => {
  const pgid = spawnGroup()
  const record = registerChild({ pgid, command: "sleep 30", kind: "worktree" })
  expect(record).toBeDefined()
  expect(existsSync(path.join(dir, `${pgid}.json`))).toBe(true)

  const reaped = await reapOrphanedChildren()

  expect(reaped).toBe(0)
  // The owner (this test process) is alive, so it remains responsible.
  expect(processAlive(pgid)).toBe(true)
  expect(existsSync(path.join(dir, `${pgid}.json`))).toBe(true)
  unregisterChild(pgid)
})

test("a child whose owner died is reaped and its record removed", async () => {
  const pgid = spawnGroup()
  const owner = Bun.spawn(["sleep", "0.1"], { stdout: "ignore", stderr: "ignore" })
  // Register while the owner is still alive so its start time is recorded.
  const ownerStarttime = processStartTime(owner.pid)
  expect(ownerStarttime).toBeDefined()
  registerChild({ pgid, command: "sleep 30", kind: "background", ownerPid: owner.pid })
  await owner.exited

  const reaped = await reapOrphanedChildren()

  expect(reaped).toBe(1)
  expect(processAlive(pgid)).toBe(false)
  expect(existsSync(path.join(dir, `${pgid}.json`))).toBe(false)
})

test("a reused pgid is never signalled", async () => {
  const pgid = spawnGroup()
  const record = registerChild({ pgid, command: "sleep 30", kind: "worktree" })
  expect(record).toBeDefined()
  // Simulate a pid-reuse: the record's start time no longer matches the group.
  const { writeFileSync } = await import("node:fs")
  writeFileSync(path.join(dir, `${pgid}.json`), JSON.stringify({ ...record, starttime: "1", ownerPid: 999999 }))

  const reaped = await reapOrphanedChildren()

  expect(reaped).toBe(0)
  expect(processAlive(pgid)).toBe(true)
  expect(existsSync(path.join(dir, `${pgid}.json`))).toBe(false)
})

test("killOwnedChildren stops only groups this process registered", async () => {
  const mine = spawnGroup()
  const foreign = spawnGroup()
  registerChild({ pgid: mine, command: "sleep 30", kind: "background" })
  // A record from another (live) process must survive this shutdown path.
  registerChild({ pgid: foreign, command: "sleep 30", kind: "background", ownerPid: process.ppid })

  const killed = await killOwnedChildren(process.pid)

  expect(killed).toBe(1)
  expect(processAlive(mine)).toBe(false)
  expect(processAlive(foreign)).toBe(true)
  expect(existsSync(path.join(dir, `${mine}.json`))).toBe(false)
  expect(existsSync(path.join(dir, `${foreign}.json`))).toBe(true)
})

test("non-Linux platforms have no groups to register", () => {
  if (process.platform === "win32") {
    expect(registerChild({ pgid: 1, command: "x", kind: "background" })).toBeUndefined()
  }
  expect(childRegistryDir()).toBe(dir)
})
