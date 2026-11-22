// ADR-031 D1: the project gate is declared by the plan, not by every item. Five
// PM4 items declared the same eleven project-wide commands, so one audit ran
// them five times. The union runs once, and its failure is scope-wide.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { releaseGate } from "../../../src/nocowboy/roadmap/audit/release-half"

const roots: string[] = []

function root(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nocowboy-release-gate-"))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const gate = (command: string) => ({ type: "cmd", command, tier: "release" })

describe("releaseGate", () => {
  it("runs a shared proof once, however many features declare it", async () => {
    const dir = root()
    const progress: string[] = []
    const result = await releaseGate({
      root: dir,
      features: [
        { id: "ds-20", verify: [gate("true")] },
        { id: "ds-24", verify: [gate("true")] },
      ],
      timeoutMs: 5_000,
      onProgress: (line) => progress.push(line),
    })

    expect(result.commands).toBe(1)
    expect(result.failure).toBeUndefined()
    expect(result.cancelled).toBe(false)
    expect(progress.join("")).toContain("release gate")
  })

  it("does nothing when no feature declares a release proof", async () => {
    const result = await releaseGate({
      root: root(),
      features: [{ id: "ds-20", verify: ["true"] }],
      timeoutMs: 5_000,
    })

    expect(result).toEqual({ commands: 0, cancelled: false })
  })

  it("names the failing command and every feature that declared it", async () => {
    const result = await releaseGate({
      root: root(),
      features: [
        { id: "ds-20", verify: [gate("exit 3")] },
        { id: "ds-24", verify: [gate("exit 3")] },
      ],
      timeoutMs: 5_000,
    })

    expect(result.commands).toBe(1)
    expect(result.failure).toContain("release gate failed: exit 3")
    expect(result.failure).not.toContain("FAIL ")
    expect(result.failure).toContain('"ds-20", "ds-24"')
  })

  it("stops when the run is cancelled before the gate starts", async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await releaseGate({
      root: root(),
      features: [{ id: "ds-20", verify: [gate("true")] }],
      timeoutMs: 5_000,
      signal: controller.signal,
    })

    expect(result.cancelled).toBe(true)
    expect(result.commands).toBe(0)
  })
})
