// Regression: harness state must not collide with the project-id file.
//
// `project.ts` caches the project id as a FILE at `<git-common-dir>/nocowboy`
// (it reads the same path back on the next start). The trunk lock, the runner
// queue and the workspace-lease metadata used to live under that exact path as
// a directory, so on every real repository the first state write failed with
// ENOTDIR (path component is a file) or EEXIST. This test builds that repository
// shape — a real git repo with the project-id file written the way project init
// writes it — and proves every state writer works beside it, with the file left
// untouched.

import { afterEach, describe, expect, it } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Flock } from "@nocowboy/core/util/flock"
import * as RunnerQueue from "@/nocowboy/roadmap/runner-queue"
import { trunkLockDir, withTrunkLockSync } from "@/nocowboy/roadmap/trunk-lock"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"

const flockState = mkdtempSync(path.join(tmpdir(), "harness-state-flock-"))
Flock.setGlobal({ state: flockState })

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await WorkspaceLease.release(root).catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
  WorkspaceLease.resetForTests()
})

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
}

/** A repository opened by the harness: `.git/nocowboy` is a 40-byte id FILE. */
function repoWithProjectIdFile(): { root: string; common: string; projectId: string } {
  const root = mkdtempSync(path.join(tmpdir(), "harness-state-"))
  roots.push(root)
  execFileSync("git", ["init", "-q", "-b", "main", root])
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "# repo\n")
  git(root, "add", "-A")
  git(root, "commit", "-qm", "init")
  const projectId = git(root, "rev-list", "--max-parents=0", "HEAD")
  const common = path.resolve(root, git(root, "rev-parse", "--git-common-dir"))
  writeFileSync(path.join(common, "nocowboy"), projectId)
  return { root, common, projectId }
}

function assertProjectIdIntact(common: string, projectId: string): void {
  const file = path.join(common, "nocowboy")
  expect(statSync(file).isFile()).toBe(true)
  expect(readFileSync(file, "utf8")).toBe(projectId)
}

describe("harness state beside the project-id file", () => {
  it("takes the trunk lock under nocowboy-state and leaves .git/nocowboy a file", () => {
    const { root, common, projectId } = repoWithProjectIdFile()
    expect(trunkLockDir(root)).toBe(path.join(common, "nocowboy-state", "locks", "trunk.lock"))

    expect(withTrunkLockSync(root, () => 42)).toBe(42)

    assertProjectIdIntact(common, projectId)
    expect(statSync(path.join(common, "nocowboy-state")).isDirectory()).toBe(true)
  })

  it("registers a runner and claims/releases through the queue", () => {
    const { root, common, projectId } = repoWithProjectIdFile()
    expect(RunnerQueue.queueDir(root)).toBe(path.join(common, "nocowboy-state", "runner-queue"))

    const record = RunnerQueue.registerRunner(root, { id: "runner-1" })
    expect(record.id).toBe("runner-1")

    expect(RunnerQueue.enqueue(root, ["item-1"])).toEqual(["item-1"])
    const claim = RunnerQueue.claimNext(root, { id: "runner-1" }, { leaseMs: 60_000 })
    expect(claim.claim?.item).toBe("item-1")
    expect(claim.claim?.runnerId).toBe("runner-1")
    expect(RunnerQueue.status(root).holders["item-1"]).toBe("runner-1")

    expect(RunnerQueue.release(root, "item-1", "runner-1")).toBe(true)
    expect(RunnerQueue.status(root).holders["item-1"]).toBeUndefined()
    const reclaimed = RunnerQueue.claimNext(root, { id: "runner-1" }, { leaseMs: 60_000 })
    expect(reclaimed.claim?.item).toBe("item-1")
    expect(reclaimed.claim?.attempt).toBeGreaterThan(1)
    expect(RunnerQueue.release(root, "item-1", "runner-1")).toBe(true)

    assertProjectIdIntact(common, projectId)
  })

  it("writes and reads workspace-lease metadata under nocowboy-state", async () => {
    const { root, common, projectId } = repoWithProjectIdFile()
    const meta = path.join(common, "nocowboy-state", "workspace-lease.json")

    const lease = await WorkspaceLease.acquire({ root, sessionID: "session-1", runId: "run-1" })
    expect(readFileSync(meta, "utf8")).toContain('"sessionID": "session-1"')
    expect(WorkspaceLease.peek(root)).toMatchObject({ held: true, ours: true })
    expect(WorkspaceLease.peek(root).owner?.runId).toBe("run-1")

    await lease.release()
    expect(WorkspaceLease.peek(root).held).toBe(false)
    assertProjectIdIntact(common, projectId)
  })
})
