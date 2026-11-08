// The run status must name what limits the run: occupied heavy slots, the heavy
// queue and its wait, provider budget/cooldown and incidents, e2e leases, load.

import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHeavyGovernor } from "../../../src/nocowboy/governor/heavy"
import { createProviderGovernor } from "../../../src/nocowboy/governor/provider"
import { acquireEnvironmentLease, cleanupEnvironmentForItem, environmentStats } from "../../../src/nocowboy/governor/environment"
import { renderGovernorStatus } from "../../../src/nocowboy/governor/status"
import { resolveGovernorLimits, stableHash } from "../../../src/nocowboy/governor/limits"

const roots: string[] = []

afterEach(() => {
  cleanupEnvironmentForItem("status-item")
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-governor-status-"))
  roots.push(dir)
  return dir
}

describe("governor/status", () => {
  it("renders slots, queue, provider wait/incidents, e2e leases and load", async () => {
    let time = 0
    const heavy = createHeavyGovernor({ heavyConcurrency: 1 }, { now: () => time })
    const held = await heavy.acquire({ command: "bun test", item: "alpha" })
    const queued = heavy.acquire({ command: "bun typecheck", item: "beta" })
    time += 25

    const provider = createProviderGovernor({
      limits: {
        providerConcurrency: 2,
        providerPerHour: 10,
        providerMaxRetries: 3,
        providerBaseBackoffMs: 100,
        providerMaxBackoffMs: 1_000,
      },
      now: () => time,
      jitter: () => 0,
    })
    provider.noteRateLimit({ provider: "deepseek", status: 429, message: "too many requests", attempt: 1 })

    const root = tempDir()
    const limits = {
      ...resolveGovernorLimits(),
      portRangeStart: 53_000 + (stableHash(root) % 500),
      portRangeSize: 20,
    }
    acquireEnvironmentLease({ root, item: "status-item", limits })

    const text = renderGovernorStatus({
      heavy,
      provider,
      environment: environmentStats(),
      load: [1.25, 2.5, 0.75],
    })

    expect(text).toContain("resource governor")
    expect(text).toContain("heavy commands: 1/1 slots busy, 1 queued")
    expect(text).toContain('heavy queue: [beta] "bun typecheck" waiting')
    expect(text).toContain("provider: 0/2 calls, 0 queued, 10/10 tokens")
    expect(text).toContain("provider cooldown: 50ms remaining")
    expect(text).toContain("provider incidents: 1 recorded; last deepseek HTTP 429")
    expect(text).toContain("e2e environment leases: 1 active (status-item)")
    expect(text).toContain("load average: 1.25 2.50 0.75")

    held.release()
    const permit = await queued
    permit.release()
    expect(existsSync(root)).toBe(true)
  })
})
