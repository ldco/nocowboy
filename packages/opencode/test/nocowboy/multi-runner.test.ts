// Multi-runner mode: several interchangeable runner processes share one durable
// item queue, one short trunk writer and one global merge queue.
//
// The guarantees are cross-process by construction, so the tests that must
// prove them spawn real child processes and SIGKILL them. Waits poll with a
// deadline instead of sleeping on a fixed clock.

import { afterEach, describe, expect, it } from "bun:test"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Flock } from "@nocowboy/core/util/flock"
import * as MultiRunner from "@/nocowboy/roadmap/multi-runner"
import * as RunnerQueue from "@/nocowboy/roadmap/runner-queue"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"
import { withTrunkLock } from "@/nocowboy/roadmap/trunk-lock"

const pkgRoot = path.resolve(import.meta.dir, "../..")
const worker = path.join(import.meta.dir, "../fixture/multi-runner-worker.ts")
const leaseWorker = path.join(import.meta.dir, "../fixture/workspace-lease-worker.ts")
const flockState = mkdtempSync(path.join(tmpdir(), "multi-runner-flock-"))
Flock.setGlobal({ state: flockState })

const roots: string[] = []
const children: ChildProcess[] = []

afterEach(async () => {
  for (const proc of children.splice(0)) {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
}

function repo(ids: string[]): string {
  const root = mkdtempSync(path.join(tmpdir(), "multi-runner-"))
  roots.push(root)
  execFileSync("git", ["init", "-q", "-b", "main", root])
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  fs.mkdirSync(path.join(root, "docs"), { recursive: true })
  fs.writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  fs.writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    `${JSON.stringify({ features: ids.map((id) => ({ id, title: id, status: "planned" })) }, null, 2)}\n`,
  )
  fs.writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
  fs.writeFileSync(path.join(root, "docs", "CHANGELOG.md"), "# Changelog\n")
  git(root, "add", "-A")
  git(root, "commit", "-qm", "init")
  return root
}

function launch(file: string, message: unknown, env: Record<string, string> = {}) {
  const proc = spawn(process.execPath, [file, JSON.stringify(message)], {
    cwd: pkgRoot,
    env: { ...process.env, FLOCK_STATE: flockState, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  children.push(proc)
  let buffer = ""
  let stderr = ""
  proc.stderr?.on("data", (data) => (stderr += String(data)))
  const ready = new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker did not answer in 10s: ${buffer}${stderr}`)), 10_000)
    proc.stdout?.on("data", (data) => {
      buffer += String(data)
      const line = buffer.indexOf("\n")
      if (line < 0) return
      clearTimeout(timer)
      try {
        resolve(JSON.parse(buffer.slice(0, line)))
      } catch (error) {
        reject(error)
      }
    })
    proc.once("exit", (code) => {
      if (buffer.includes("\n")) return
      clearTimeout(timer)
      reject(new Error(`worker exited before answering (code ${code}): ${stderr}`))
    })
  })
  const closed = new Promise<void>((resolve) => proc.once("close", () => resolve()))
  return { proc, ready, closed }
}

async function stop(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return
  const closed = new Promise<void>((resolve) => proc.once("close", () => resolve()))
  proc.kill("SIGKILL")
  await closed
}

async function pollUntil<T>(fn: () => T | undefined, deadlineMs = 5_000): Promise<T> {
  const stopAt = Date.now() + deadlineMs
  while (Date.now() < stopAt) {
    const value = fn()
    if (value !== undefined) return value
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        clearTimeout(timer)
        resolve(undefined)
      }, 20)
    })
  }
  throw new Error("condition did not become true before the deadline")
}

function settings(overrides: Partial<MultiRunner.MultiRunnerSettings> = {}): MultiRunner.MultiRunnerSettings {
  return {
    enabled: true,
    leaseMs: 60_000,
    heartbeatMs: 10_000,
    orphanPolicy: "keep",
    maxRunners: 16,
    ...overrides,
  }
}

describe("multi-runner mode gate", () => {
  it("is opt-in: the default is one coordinator", () => {
    const root = repo(["a"])
    expect(MultiRunner.modeFromConfig(root, undefined).mode).toBe("single")
    expect(MultiRunner.modeFromConfig(root, { enabled: false }).mode).toBe("single")
    const multi = MultiRunner.modeFromConfig(root, { enabled: true, lease_ms: 5_000 })
    expect(multi.mode).toBe("multi")
    if (multi.mode === "multi") expect(multi.settings.leaseMs).toBe(5_000)
  })

  it("refuses to enable without the workspace-lease primitive", () => {
    const plain = mkdtempSync(path.join(tmpdir(), "multi-runner-nogit-"))
    roots.push(plain)
    const mode = MultiRunner.modeFromConfig(plain, { enabled: true })
    expect(mode.mode).toBe("refused")
    if (mode.mode === "refused") {
      expect(mode.code).toBe("multi_runner_refused")
      expect(mode.error).toContain("harness-workspace-lease")
    }
  })

  it("refuses to start while a single coordinator owns the trunk lease", async () => {
    const root = repo(["a"])
    const holder = launch(leaseWorker, { mode: "hold", root, sessionID: "coordinator", runId: "run-1" })
    expect((await holder.ready).ok).toBe(true)
    const opened = await MultiRunner.open({ root, runnerId: "runner-1", settings: settings() })
    expect(opened.ok).toBe(false)
    if (!opened.ok) {
      expect(opened.code).toBe("multi_runner_refused")
      expect(opened.error).toContain("single coordinator")
    }
    await stop(holder.proc)
    const retry = await MultiRunner.open({ root, runnerId: "runner-1", settings: settings() })
    expect(retry.ok).toBe(true)
    MultiRunner.close(root, "runner-1")
  })

  it("does not refuse on a lease whose owner was killed", async () => {
    // A crash leaves the lease directory behind. Refusing there tells the user
    // to stop a run that no longer exists — the trunk lock is the thing that
    // must decide, and it reclaims a dead owner.
    const root = repo(["a"])
    const holder = launch(leaseWorker, { mode: "hold", root, sessionID: "coordinator" })
    expect((await holder.ready).ok).toBe(true)
    holder.proc.kill("SIGKILL")
    await new Promise((resolve) => {
      holder.proc.once("exit", () => resolve(undefined))
    })

    const view = await WorkspaceLease.status(root)
    expect(view.held).toBe(false)
    expect(view.stale).toBe(true)

    const opened = await MultiRunner.open({ root, runnerId: "runner-1", settings: settings() })
    expect(opened.ok).toBe(true)
    MultiRunner.close(root, "runner-1")
  })
})

describe("durable queue claim", () => {
  it("never yields a duplicate claim across runner processes", async () => {
    const items = ["item-a", "item-b", "item-c", "item-d", "item-e", "item-f"]
    const root = repo(items)
    RunnerQueue.enqueue(root, items)

    const runs = items.map((_, index) =>
      launch(worker, { mode: "hold-next", root, runnerId: `runner-${index}`, leaseMs: 60_000 }),
    )
    const answers = await Promise.all(runs.map((run) => run.ready))
    const claimed = answers.map((answer) => answer.claim?.item).filter((item): item is string => typeof item === "string")
    expect(claimed).toHaveLength(items.length)
    expect(new Set(claimed).size).toBe(items.length)
    expect([...claimed].sort()).toEqual([...items].sort())
    // Every holder is still alive, so the status view must show six live claims.
    const view = MultiRunner.status(root)
    expect(view.claims.filter((claim) => claim.live)).toHaveLength(items.length)
    expect(Object.keys(view.holders)).toHaveLength(items.length)
    for (const run of runs) await stop(run.proc)
  })

  it("shows the holder and rejects a second owner", async () => {
    const root = repo(["item-a"])
    RunnerQueue.enqueue(root, ["item-a"])
    const holder = launch(worker, { mode: "hold", root, runnerId: "runner-a", item: "item-a", leaseMs: 60_000 })
    expect((await holder.ready).ok).toBe(true)

    const second = MultiRunner.claimItem({ root, item: "item-a", runnerId: "runner-b", settings: settings() })
    expect(second.ok).toBe(false)
    if (!second.ok) {
      expect(second.code).toBe("runner_claim_rejected")
      expect(second.owner?.runnerId).toBe("runner-a")
    }
    expect(() => RunnerQueue.heartbeat(root, "item-a", "runner-b")).toThrow()

    const view = MultiRunner.status(root)
    expect(view.holders["item-a"]).toBe("runner-a")
    expect(view.claims.find((claim) => claim.item === "item-a")?.runnerId).toBe("runner-a")
    expect(view.runners.find((runner) => runner.id === "runner-a")?.live).toBe(true)

    await stop(holder.proc)
  })
})

describe("crash recovery and orphan worktrees", () => {
  it("returns a killed runner's item and aborts its orphan worktree", async () => {
    const root = repo(["item-x"])
    const directory = path.join(root, ".nocowboy", "worktrees", "item-x")
    git(root, "worktree", "add", "-q", "-b", "task/item-x", directory)
    RunnerQueue.enqueue(root, ["item-x"])

    const holder = launch(worker, { mode: "hold", root, runnerId: "runner-crash", item: "item-x", leaseMs: 60_000 })
    expect((await holder.ready).ok).toBe(true)
    await stop(holder.proc)

    // The pid is dead, so recovery does not wait out the 60 s TTL.
    const recovered = await MultiRunner.recover({
      root,
      settings: settings({ orphanPolicy: "abort" }),
    })
    expect(recovered.released).toContain("item-x")
    expect(recovered.orphans).toEqual([{ id: "item-x", action: "aborted" }])
    expect(fs.existsSync(directory)).toBe(false)
    expect(git(root, "branch", "--list", "task/item-x")).toBe("")

    const next = RunnerQueue.claimNext(root, { id: "runner-next" }, { leaseMs: 60_000 })
    expect(next.claim?.item).toBe("item-x")
    expect(next.claim?.attempt).toBeGreaterThan(1)
  })

  it("returns an item when the claim TTL expires", () => {
    const root = repo(["item-ttl"])
    RunnerQueue.enqueue(root, ["item-ttl"])
    const t0 = Date.now()
    RunnerQueue.claimItem(root, "item-ttl", { id: "ttl-runner" }, { leaseMs: 100, now: () => t0 })
    // The pid is alive; only the clock is past the TTL.
    const recovered = RunnerQueue.recover(root, { now: () => t0 + 200 })
    expect(recovered.released).toEqual(["item-ttl"])
    const next = RunnerQueue.claimNext(root, { id: "ttl-next" }, { leaseMs: 100, now: () => t0 + 300 })
    expect(next.claim?.item).toBe("item-ttl")
  })
})

describe("one trunk writer", () => {
  it("serializes finish/audit sections across processes", async () => {
    const root = repo(["a"])
    const marker = path.join(root, "markers.txt")
    writeFileSync(marker, "")
    const first = launch(worker, { mode: "critical", root, markerFile: marker, label: "A", holdMs: 200 })
    const second = launch(worker, { mode: "critical", root, markerFile: marker, label: "B", holdMs: 200 })
    await Promise.all([first.ready, second.ready])
    await Promise.all([first.closed, second.closed])
    const lines = readFileSync(marker, "utf8").trim().split("\n")
    for (const label of ["A", "B"]) {
      const start = lines.indexOf(`${label}-start`)
      const end = lines.indexOf(`${label}-end`)
      expect(start).toBeGreaterThanOrEqual(0)
      expect(end).toBe(start + 1)
    }
  })

  it("never loses a roadmap update under concurrent writers", async () => {
    const ids = ["f1", "f2", "f3", "f4", "f5", "f6"]
    const root = repo(ids)
    const runs = ids.map((id) => launch(worker, { mode: "mark-in-review", root, id }))
    const answers = await Promise.all(runs.map((run) => run.ready))
    expect(answers.every((answer) => answer.ok && answer.changed)).toBe(true)
    const roadmap = JSON.parse(readFileSync(path.join(root, "docs/roadmap.json"), "utf8")) as {
      features: Array<{ id: string; status: string }>
    }
    const statuses = Object.fromEntries(roadmap.features.map((feature) => [feature.id, feature.status]))
    for (const id of ids) expect(statuses[id]).toBe("in_review")
  })
})

describe("global merge queue and completion-audit", () => {
  it("keeps one FIFO order across runner processes and audits after merging", async () => {
    const root = repo(["merged-a", "merged-b"])
    const first = launch(worker, { mode: "enqueue-merge", root, ids: ["merge-a"] })
    expect((await first.ready).ok).toBe(true)
    MultiRunner.enqueueMerges(root, ["merge-b"])
    expect(RunnerQueue.pendingMerges(root)).toEqual(["merge-a", "merge-b"])

    const order: string[] = []
    const seen: string[][] = []
    const drained = await MultiRunner.drainMerges({
      root,
      finishStack: async (ids) => {
        order.push("merge")
        seen.push([...ids])
        return { ok: true, merged: [...ids], failed: [] }
      },
      audit: async () => {
        order.push("audit")
        return { ok: true }
      },
    })
    expect(drained.ok).toBe(true)
    expect(seen).toEqual([["merge-a", "merge-b"]])
    expect(order).toEqual(["merge", "audit"])
    expect(RunnerQueue.pendingMerges(root)).toEqual([])
  })

  it("merges a queue only once when two runners drain concurrently", async () => {
    const root = repo(["merged-a"])
    MultiRunner.enqueueMerges(root, ["merge-a", "merge-b"])
    let merges = 0
    let audits = 0
    const finishStack = async (ids: string[]) => {
      merges += 1
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          clearTimeout(timer)
          resolve(undefined)
        }, 60)
      })
      return { ok: true, merged: [...ids], failed: [] }
    }
    const audit = async () => {
      audits += 1
      return { ok: true }
    }
    const [one, two] = await Promise.all([
      MultiRunner.drainMerges({ root, finishStack, audit }),
      MultiRunner.drainMerges({ root, finishStack, audit }),
    ])
    expect(merges).toBe(1)
    expect(audits).toBe(1)
    expect([one.drained, two.drained].filter(Boolean)).toHaveLength(1)
  })

  it("keeps failure evidence and removes only handled ids", async () => {
    const root = repo(["merged-a"])
    MultiRunner.enqueueMerges(root, ["merge-a", "merge-b"])
    const drained = await MultiRunner.drainMerges({
      root,
      finishStack: async () => ({
        ok: false,
        merged: ["merge-a"],
        failed: [{ id: "merge-b", report: "❌ cmd verify\n  boom\nFAIL merge-b" }],
      }),
      audit: async () => ({ ok: false, error: "audit failed" }),
    })
    expect(drained.merged).toEqual(["merge-a"])
    expect(drained.failed).toEqual(["merge-b"])
    expect(drained.failures[0]?.report).toContain("FAIL merge-b")
    expect(drained.audit).toEqual({ ok: false, error: "audit failed" })
    expect(RunnerQueue.pendingMerges(root)).toEqual([])
  })
})

describe("trunk lock", () => {
  it("is reentrant and releases on completion", async () => {
    const root = repo(["a"])
    const value = await withTrunkLock(root, async () => {
      return withTrunkLock(root, async () => 42)
    })
    expect(value).toBe(42)
    const status = await pollUntil(() => {
      const view = MultiRunner.status(root)
      return view.trunk.held ? undefined : view
    })
    expect(status.trunk.held).toBe(false)
  })
})

// The drain audit used to call `RoadmapAudit.run({ root })`, which resolves to
// the FULL whole-archive sweep and promotes merged rows. That emptied
// "Awaiting completion audit" after every merge (PM4, 2026-11-14). The drain
// now resolves the mode from the plan: a boundary check while work is
// startable, the completion sweep only when the plan has drained.
describe("the post-drain audit mode", () => {
  const writeRoadmap = (root: string, features: Array<{ id: string; status: string }>) => {
    writeFileSync(path.join(root, "docs", "roadmap.json"), `${JSON.stringify({ features }, null, 2)}\n`)
  }

  it("runs the boundary check while the plan still has startable work", () => {
    const root = repo([])
    writeRoadmap(root, [
      { id: "a", status: "merged" },
      { id: "b", status: "planned" },
    ])
    expect(MultiRunner.drainAuditMode(root)).toBe("scoped")
  })

  it("runs the completion sweep when the plan has drained", () => {
    const root = repo([])
    writeRoadmap(root, [{ id: "a", status: "merged" }])
    expect(MultiRunner.drainAuditMode(root)).toBe("completion")
  })

  it("falls back to the boundary check when the roadmap is unreadable", () => {
    const root = repo([])
    rmSync(path.join(root, "docs", "roadmap.json"))
    expect(MultiRunner.drainAuditMode(root)).toBe("scoped")
  })
})
