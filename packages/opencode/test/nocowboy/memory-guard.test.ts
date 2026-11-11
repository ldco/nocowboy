import { afterEach, describe, expect, it } from "bun:test"
import {
  DEFAULT_SOFT_LIMIT_BYTES,
  checkNow,
  evaluate,
  listenerCount,
  parseAnon,
  reset,
  start,
  subscribePressure,
  underPressure,
} from "@/nocowboy/memory-guard"

const GiB = 1024 * 1024 * 1024

afterEach(() => reset())

describe("parseAnon", () => {
  it("reads the anon line of a cgroup v2 memory.stat", () => {
    const stat = ["anon 123456", "file 999", "kernel_stack 4096"].join("\n")
    expect(parseAnon(stat)).toBe(123456)
  })

  it("returns undefined when the file has no anon line", () => {
    expect(parseAnon("file 999\n")).toBeUndefined()
    expect(parseAnon("")).toBeUndefined()
  })

  it("rejects a non-numeric value instead of returning NaN", () => {
    expect(parseAnon("anon not-a-number")).toBeUndefined()
  })
})

describe("evaluate", () => {
  const sample = (anonBytes: number) => ({ anonBytes, source: "cgroup" as const })

  it("stays quiet below the limit", () => {
    const decision = evaluate({ sample: sample(5 * GiB), now: 1_000 })
    expect(decision).toEqual({ pressure: false, reason: "below-limit" })
  })

  it("reports pressure at and above the limit", () => {
    expect(evaluate({ sample: sample(DEFAULT_SOFT_LIMIT_BYTES), now: 1_000 }).reason).toBe("pressure")
    expect(evaluate({ sample: sample(7 * GiB), now: 1_000 }).reason).toBe("pressure")
  })

  it("does not fire again inside the cooldown", () => {
    const first = evaluate({ sample: sample(7 * GiB), now: 0 })
    expect(first.reason).toBe("pressure")
    const second = evaluate({ sample: sample(7 * GiB), now: 1_000, lastPressureAt: 0 })
    expect(second).toEqual({ pressure: false, reason: "cooldown" })
    const third = evaluate({ sample: sample(7 * GiB), now: 60_000, lastPressureAt: 0 })
    expect(third.reason).toBe("pressure")
  })
})

describe("start", () => {
  function harness(values: number[]) {
    const ticks: (() => void)[] = []
    const fired: number[] = []
    const relieved: number[] = []
    let now = 0
    let index = 0
    const stop = start({
      softLimitBytes: 6 * GiB,
      cooldownMs: 60_000,
      now: () => now,
      sample: () => ({ anonBytes: Math.min(values[index++] ?? values.at(-1)!, Number.MAX_SAFE_INTEGER), source: "cgroup" }),
      subscribe: (tick) => {
        ticks.push(tick)
        return () => ticks.splice(ticks.indexOf(tick), 1)
      },
      onPressure: (sample) => fired.push(sample.anonBytes),
      onRelief: (sample) => relieved.push(sample.anonBytes),
      collectGarbage: () => {},
    })
    return {
      stop,
      fired,
      relieved,
      tick: (advanceMs = 60_000) => {
        now += advanceMs
        for (const item of [...ticks]) item()
      },
      remainingTicks: () => ticks.length,
    }
  }

  it("fires once per cooldown while pressure lasts and marks the process under pressure", () => {
    // Ticks land inside the 60 s cooldown, so two of them collapse into one
    // relief action instead of hammering gc once per observation.
    const run = harness([5 * GiB, 7 * GiB, 7 * GiB, 7 * GiB])
    run.tick()
    expect(run.fired).toEqual([])
    expect(underPressure()).toBe(false)
    run.tick()
    expect(run.fired).toEqual([7 * GiB])
    expect(underPressure()).toBe(true)
    run.tick(30_000)
    expect(run.fired).toEqual([7 * GiB])
    run.tick(30_000)
    expect(run.fired).toEqual([7 * GiB, 7 * GiB])
  })

  it("relieves pressure only below the hysteresis threshold, not at the limit", () => {
    const run = harness([7 * GiB, 6 * GiB, 5 * GiB])
    run.tick()
    expect(underPressure()).toBe(true)
    run.tick()
    // Exactly at the limit is still pressure; no relief.
    expect(underPressure()).toBe(true)
    run.tick()
    expect(underPressure()).toBe(false)
    expect(run.relieved).toEqual([5 * GiB])
  })

  it("unsubscribes on stop", () => {
    const run = harness([1 * GiB])
    expect(run.remainingTicks()).toBe(1)
    run.stop()
    expect(run.remainingTicks()).toBe(0)
  })
})

describe("subscribePressure", () => {
  function harness(values: number[]) {
    const ticks: (() => void)[] = []
    let now = 0
    let index = 0
    const stop = start({
      softLimitBytes: 6 * GiB,
      cooldownMs: 60_000,
      now: () => now,
      sample: () => ({ anonBytes: values[index++] ?? values.at(-1)!, source: "cgroup" }),
      subscribe: (tick) => {
        ticks.push(tick)
        return () => ticks.splice(ticks.indexOf(tick), 1)
      },
      collectGarbage: () => {},
    })
    return {
      stop,
      tick: (advanceMs = 60_000) => {
        now += advanceMs
        for (const item of [...ticks]) item()
      },
    }
  }

  it("notifies subscribers on the pressure decision, not below the limit", () => {
    const seen: number[] = []
    const off = subscribePressure((sample) => seen.push(sample.anonBytes))
    const run = harness([5 * GiB, 7 * GiB])
    run.tick()
    expect(seen).toEqual([])
    run.tick()
    expect(seen).toEqual([7 * GiB])
    off()
    run.stop()
  })

  it("stops notifying after unsubscribe", () => {
    const seen: number[] = []
    const off = subscribePressure((sample) => seen.push(sample.anonBytes))
    off()
    const run = harness([7 * GiB])
    run.tick()
    expect(seen).toEqual([])
    run.stop()
  })

  it("isolates a throwing subscriber so the others still run", () => {
    const seen: number[] = []
    const offA = subscribePressure(() => {
      throw new Error("listener boom")
    })
    const offB = subscribePressure((sample) => seen.push(sample.anonBytes))
    const run = harness([7 * GiB])
    run.tick()
    expect(seen).toEqual([7 * GiB])
    offA()
    offB()
    run.stop()
  })

  it("fires once per cooldown, matching the guard's relief cadence", () => {
    const seen: number[] = []
    const off = subscribePressure((sample) => seen.push(sample.anonBytes))
    const run = harness([7 * GiB, 7 * GiB, 7 * GiB])
    run.tick()
    // Inside the 60 s cooldown the guard stays quiet, so subscribers are not
    // asked to free memory twice for the same observation burst.
    run.tick(30_000)
    expect(seen).toEqual([7 * GiB])
    run.tick(30_000)
    expect(seen).toEqual([7 * GiB, 7 * GiB])
    off()
    run.stop()
  })
})

describe("checkNow (no background watcher)", () => {
  it("samples at the checkpoint and registers no listener", () => {
    reset()
    const decision = checkNow({
      sample: () => ({ anonBytes: 7 * GiB, source: "cgroup" }),
      now: () => 0,
      softLimitBytes: 6 * GiB,
      collectGarbage: () => {},
    })
    expect(decision.reason).toBe("pressure")
    expect(underPressure()).toBe(true)
    // The whole point of ADR-013: observing does not subscribe anything.
    expect(listenerCount()).toBe(0)
  })

  it("stays quiet below the limit and clears the pressure flag above relief", () => {
    reset()
    const at = { now: 0 }
    const sample = (gib: number) => () => ({ anonBytes: gib * GiB, source: "cgroup" as const })
    checkNow({
      sample: sample(7),
      now: () => at.now,
      softLimitBytes: 6 * GiB,
      collectGarbage: () => {},
    })
    expect(underPressure()).toBe(true)
    at.now = 90_000
    checkNow({
      sample: sample(5),
      now: () => at.now,
      softLimitBytes: 6 * GiB,
      collectGarbage: () => {},
    })
    expect(underPressure()).toBe(false)
  })

  it("honours the cooldown between pressure actions", () => {
    reset()
    let collected = 0
    const input = {
      sample: () => ({ anonBytes: 7 * GiB, source: "cgroup" as const }),
      now: () => 0,
      softLimitBytes: 6 * GiB,
      collectGarbage: () => {
        collected++
      },
    }
    expect(checkNow(input).reason).toBe("pressure")
    expect(checkNow(input).reason).toBe("cooldown")
    expect(collected).toBe(1)
  })
})
