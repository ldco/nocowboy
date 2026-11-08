// Shared provider governor: concurrency, hourly token bucket, bounded 429
// backoff with jitter, incident recording and the storm stop. The clock is
// injected, so every assertion is deterministic.

import { describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createProviderGovernor,
  createProviderIncidentSink,
  type ProviderIncident,
} from "../../../src/nocowboy/governor/provider"
import { createSemaphore } from "../../../src/nocowboy/governor/semaphore"

const LIMITS = {
  providerConcurrency: 2,
  providerPerHour: 100,
  providerMaxRetries: 3,
  providerBaseBackoffMs: 100,
  providerMaxBackoffMs: 1_000,
}

describe("governor/provider concurrency", () => {
  it("limits concurrent calls and records the wait", async () => {
    let time = 0
    const governor = createProviderGovernor({ limits: LIMITS, now: () => time, jitter: () => 0.5 })
    const first = await governor.acquire({ provider: "deepseek" })
    const second = await governor.acquire({ provider: "deepseek" })
    const pending = governor.acquire({ provider: "deepseek" })
    expect(governor.stats()).toMatchObject({ active: 2, queued: 1 })

    time += 30
    first.release()
    const third = await pending
    expect(third.waitMs).toBe(30)
    expect(governor.stats()).toMatchObject({ active: 2, queued: 0, waitedCalls: 1, totalWaitMs: 30 })
    second.release()
    third.release()
    expect(governor.stats().active).toBe(0)
  })

  it("refills the hourly token bucket", async () => {
    let time = 0
    const governor = createProviderGovernor({
      limits: { ...LIMITS, providerConcurrency: 5, providerPerHour: 2 },
      now: () => time,
    })
    const first = await governor.acquire()
    const second = await governor.acquire()
    const pending = governor.acquire()
    expect(governor.stats().tokens).toBe(0)
    expect(governor.stats().queued).toBe(1)

    first.release()
    second.release()
    governor.pump()
    expect(governor.stats().queued).toBe(1)

    // Half an hour refills exactly one token at capacity 2.
    time += 30 * 60_000
    governor.pump()
    const third = await pending
    expect(third.waitMs).toBeGreaterThan(0)
    expect(governor.stats().queued).toBe(0)
    third.release()
  })

  it("waits out a provider cooldown before admitting a call", async () => {
    let time = 1_000
    const governor = createProviderGovernor({ limits: LIMITS, now: () => time, jitter: () => 0 })
    const backoff = governor.noteRateLimit({ provider: "deepseek", attempt: 1 })
    expect(backoff.waitMs).toBe(50)
    expect(governor.stats().blockedMs).toBe(50)

    const pending = governor.acquire({ provider: "deepseek" })
    governor.pump()
    expect(governor.stats().queued).toBe(1)
    time += 60
    governor.pump()
    const permit = await pending
    expect(permit.waitMs).toBe(60)
    permit.release()
  })
})

describe("governor/provider 429 backoff", () => {
  it("grows exponentially with jitter and records every incident", () => {
    const incidents: ProviderIncident[] = []
    const governor = createProviderGovernor({
      limits: LIMITS,
      now: () => 0,
      jitter: () => 0.5,
      recordIncident: (incident) => incidents.push(incident),
    })
    const waits = [1, 2, 3].map((attempt) =>
      governor.noteRateLimit({ provider: "deepseek", status: 429, message: "rate limited", attempt }).waitMs,
    )
    // base 100 * 2^(n-1) * (0.5 + 0.5*0.5) = 75, 150, 300.
    expect(waits).toEqual([75, 150, 300])
    expect(incidents).toHaveLength(3)
    expect(incidents[1]).toMatchObject({ provider: "deepseek", status: 429, attempt: 2, exhausted: false })
  })

  it("stops the retry loop at the budget instead of storming", () => {
    const governor = createProviderGovernor({ limits: LIMITS, now: () => 0, jitter: () => 0 })
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(governor.noteRateLimit({ provider: "deepseek", attempt }).exhausted).toBe(false)
    }
    const fourth = governor.noteRateLimit({ provider: "deepseek", attempt: 4 })
    expect(fourth.exhausted).toBe(true)
    expect(fourth.waitMs).toBe(LIMITS.providerMaxBackoffMs)
    expect(governor.stats().incidents).toBe(4)
    expect(governor.stats().lastIncident?.exhausted).toBe(true)
  })

  it("counts 429s across sessions in one window, not per caller", () => {
    const governor = createProviderGovernor({ limits: LIMITS, now: () => 0, jitter: () => 0 })
    const results = Array.from({ length: 4 }, () => governor.noteRateLimit({ provider: "deepseek", attempt: 1 }))
    expect(results.map((entry) => entry.exhausted)).toEqual([false, false, false, true])
  })

  it("writes incidents as JSON lines", () => {
    const dir = mkdtempSync(join(tmpdir(), "nocowboy-provider-incidents-"))
    const file = join(dir, "incidents.jsonl")
    try {
      const governor = createProviderGovernor({
        limits: LIMITS,
        now: () => 123,
        jitter: () => 0,
        recordIncident: createProviderIncidentSink(file),
      })
      governor.noteRateLimit({ provider: "deepseek", status: 429, message: "too many requests", attempt: 1 })
      const line = readFileSync(file, "utf-8").trim()
      const parsed = JSON.parse(line) as ProviderIncident
      expect(parsed).toMatchObject({ at: 123, provider: "deepseek", status: 429, attempt: 1, exhausted: false })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("governor/semaphore (provider shared primitive)", () => {
  it("is the same FIFO primitive the heavy governor uses", async () => {
    const semaphore = createSemaphore(1)
    const held = await semaphore.acquire({ label: "model" })
    expect(semaphore.stats().queued).toBe(0)
    held.release()
    expect(semaphore.stats().active).toBe(0)
  })
})
