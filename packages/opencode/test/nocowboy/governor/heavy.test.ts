// Heavy-command classification and the semaphore as it is wired into the real
// worktree runner: two commands, one slot, the second wait recorded in item
// metrics. No mocking of the runner: the processes really start and stop.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHeavyGovernor, isHeavyCommand, isHeavyShellCommand } from "../../../src/nocowboy/governor/heavy"
import { createMemoryItemMetricsStore, createMetricsSink } from "../../../src/nocowboy/roadmap/metrics"
import { runCommand } from "../../../src/nocowboy/roadmap/worktree-runner"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-governor-heavy-"))
  roots.push(dir)
  return dir
}

describe("governor/heavy classification", () => {
  it("classifies test, typecheck, audit and build commands", () => {
    const heavy = [
      ["bun", "test"],
      ["bun", "run", "typecheck"],
      ["npm", "run", "build"],
      ["pnpm", "run", "audit"],
      ["yarn", "test"],
      ["npx", "playwright", "test"],
      ["vitest", "run"],
      ["tsc", "--noEmit"],
      ["go", "test", "./..."],
      ["cargo", "build"],
      ["bun", "run", "scripts/verify-roadmap.ts", "--all"],
    ]
    for (const argv of heavy) expect(isHeavyCommand(argv)).toBe(true)
    expect(isHeavyCommand(["bash", "-lc", "cd packages/opencode && bun test test/foo.test.ts"])).toBe(true)
    expect(isHeavyCommand(["bash", "-lc", "bun run typecheck"])).toBe(true)
  })

  it("does not gate git, echo or a commit message that mentions a test", () => {
    expect(isHeavyCommand(["git", "commit", "-m", "fix bun test flake"])).toBe(false)
    expect(isHeavyCommand(["echo", "bun test"])).toBe(false)
    expect(isHeavyShellCommand("echo bun test")).toBe(false)
    expect(isHeavyCommand(["git", "status"])).toBe(false)
  })
})

describe("governor/heavy semaphore", () => {
  it("queues beyond K and reports the queue", async () => {
    const governor = createHeavyGovernor({ heavyConcurrency: 1 })
    const first = await governor.acquire({ command: "bun test", item: "alpha" })
    let queued = false
    const second = governor.acquire({
      command: "bun typecheck",
      item: "beta",
      onQueued: () => {
        queued = true
      },
    })
    expect(queued).toBe(true)
    expect(governor.stats()).toMatchObject({ limit: 1, active: 1, queued: 1 })
    expect(governor.stats().queue[0]).toMatchObject({ label: "bun typecheck", item: "beta" })
    first.release()
    const permit = await second
    expect(permit.waitMs).toBeGreaterThanOrEqual(0)
    permit.release()
  })
})

describe("governor/heavy in runCommand", () => {
  it("serialises forced-heavy commands and records the wait in item metrics", async () => {
    const root = tempDir()
    const governor = createHeavyGovernor({ heavyConcurrency: 1 })
    const store = createMemoryItemMetricsStore()
    const metrics = createMetricsSink({ run: "run-heavy", store })

    const run = () =>
      runCommand({
        cwd: root,
        argv: ["bash", "-lc", "sleep 0.08"],
        stepKey: "verify",
        step: "heavy verify",
        timeoutMs: 20_000,
        stallMs: 20_000,
        item: "alpha",
        metrics,
        governor,
        heavy: true,
      })

    const [first, second] = await Promise.all([run(), run()])
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(first.elapsedMs + second.elapsedMs).toBeGreaterThanOrEqual(140)

    const [item] = store.loadRun("run-heavy")
    expect(item?.item).toBe("alpha")
    const waits = item?.waits ?? []
    expect(waits).toHaveLength(1)
    expect(waits[0]).toMatchObject({ kind: "heavy", label: 'bash -lc "sleep 0.08"' })
    expect(waits[0]?.ms).toBeGreaterThan(0)
    expect(governor.stats()).toMatchObject({ active: 0, queued: 0, waitedCalls: 1 })
  })

  it("does not gate a non-heavy command", async () => {
    const root = tempDir()
    const governor = createHeavyGovernor({ heavyConcurrency: 1 })
    const result = await runCommand({
      cwd: root,
      argv: ["bash", "-lc", "printf ok"],
      stepKey: "probe",
      step: "probe",
      timeoutMs: 20_000,
      stallMs: 20_000,
      governor,
    })
    expect(result.ok).toBe(true)
    expect(result.stdout).toBe("ok")
    expect(governor.stats()).toMatchObject({ active: 0, waitedCalls: 0 })
  })
})
