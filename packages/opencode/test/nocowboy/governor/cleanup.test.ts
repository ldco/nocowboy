// Cancellation must kill the whole child tree, not just the direct child: a
// hung e2e server or shell grandchild is exactly the orphan this ticket is
// about. The test records the grandchild pid, cancels, and proves it is gone.

import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { acquireEnvironmentLease, cleanupEnvironmentForItem } from "../../../src/nocowboy/governor/environment"
import { resolveGovernorLimits, stableHash } from "../../../src/nocowboy/governor/limits"
import { runCommand } from "../../../src/nocowboy/roadmap/worktree-runner"

const roots: string[] = []

afterEach(() => {
  cleanupEnvironmentForItem("cancel-item")
  cleanupEnvironmentForItem("alpha")
  cleanupEnvironmentForItem("beta")
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-governor-cleanup-"))
  roots.push(dir)
  return dir
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 2_000): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await Bun.sleep(10)
  }
  return undefined
}

describe("governor/cleanup", () => {
  it("kills the child process group on cancel and leaves no grandchild", async () => {
    const root = tempDir()
    const pidFile = join(root, "grandchild.pid")
    const controller = new AbortController()
    const pending = runCommand({
      cwd: root,
      argv: ["bash", "-lc", `sleep 30 & echo $! > "${pidFile}"; wait`],
      stepKey: "cancel-probe",
      step: "cancel probe",
      timeoutMs: 20_000,
      stallMs: 20_000,
      signal: controller.signal,
    })

    const pidText = await waitFor(() => {
      try {
        return readFileSync(pidFile, "utf-8").trim()
      } catch {
        return undefined
      }
    })
    expect(pidText).toBeTruthy()
    const pid = Number(pidText)
    expect(Number.isInteger(pid) && pid > 0).toBe(true)
    expect(pidAlive(pid)).toBe(true)

    controller.abort()
    const result = await pending
    expect(result.cancelled).toBe(true)

    const dead = await waitFor(() => (pidAlive(pid) ? undefined : true))
    expect(dead).toBe(true)
  })

  it("injects disjoint e2e ports and databases into two real runs", async () => {
    const root = tempDir()
    const limits = {
      ...resolveGovernorLimits(),
      portRangeStart: 56_000 + (stableHash(root) % 300),
      portRangeSize: 20,
    }
    const run = (item: string) =>
      runCommand({
        cwd: root,
        environmentRoot: root,
        argv: ["bash", "-lc", '# e2e isolation probe\nprintf "%s|%s" "$NOCOWBOY_E2E_DB" "$PORT"'],
        stepKey: "e2e-probe",
        step: "e2e probe",
        timeoutMs: 20_000,
        stallMs: 20_000,
        item,
        governorLimits: limits,
      })

    const [alpha, beta] = await Promise.all([run("alpha"), run("beta")])
    expect(alpha.ok).toBe(true)
    expect(beta.ok).toBe(true)
    const [alphaDb, alphaPort] = alpha.stdout.split("|")
    const [betaDb, betaPort] = beta.stdout.split("|")
    expect(alphaDb).toBeTruthy()
    expect(betaDb).toBeTruthy()
    expect(alphaDb).not.toBe(betaDb)
    expect(alphaPort).not.toBe(betaPort)
    expect(existsSync(join(alphaDb ?? "", ".."))).toBe(true)
  })

  it("removes the e2e lease directory and port locks on cleanup", () => {
    const root = tempDir()
    const limits = {
      ...resolveGovernorLimits(),
      portRangeStart: 54_000 + (stableHash(root) % 500),
      portRangeSize: 20,
    }
    const lease = acquireEnvironmentLease({ root, item: "cancel-item", limits })
    expect(existsSync(lease.directory)).toBe(true)
    cleanupEnvironmentForItem("cancel-item")
    expect(existsSync(lease.directory)).toBe(false)
    for (const port of lease.ports) {
      expect(existsSync(join(root, ".nocowboy", "governor", "ports", `${port}.lock`))).toBe(false)
    }
  })
})
