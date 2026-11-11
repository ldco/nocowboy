import { afterEach, describe, expect, test } from "bun:test"
import { Schema } from "effect"
import {
  cgroupMemoryHighMb,
  containerMaxRssMb,
  createMemoryBudget,
  CGROUP_HEADROOM_MB,
  defaultIndexingMaxRssMb,
  defaultMaxRssMb,
  describeMemory,
  evaluateMemory,
  MAX_DEFAULT_RSS_MB,
  MAX_INDEXING_RSS_MB,
  MIN_DEFAULT_RSS_MB,
  MIN_INDEXING_RSS_MB,
  resolveIndexingMemory,
  resolveMemoryLimitMb,
  systemMemory,
} from "../../src/nocowboy/budget"
import { Config } from "../../src/config/config"
import { sampleRssMb } from "../../src/nocowboy/session-metrics"

const envKey = "NOCOWBOY_MAX_RSS_MB"
const originalEnv = process.env[envKey]

afterEach(() => {
  if (originalEnv === undefined) delete process.env[envKey]
  else process.env[envKey] = originalEnv
})

describe("memory budget ceiling", () => {
  test("derives a sensible default from physical RAM and clamps it", () => {
    expect(defaultMaxRssMb(8 * 1024)).toBe(512)
    expect(defaultMaxRssMb(16 * 1024)).toBe(1024)
    expect(defaultMaxRssMb(32 * 1024)).toBe(2048)
    expect(defaultMaxRssMb(64 * 1024)).toBe(MAX_DEFAULT_RSS_MB)
    expect(defaultMaxRssMb(1 * 1024)).toBe(MIN_DEFAULT_RSS_MB)
    expect(defaultMaxRssMb(Number.NaN)).toBe(1024)
  })

  test("prefers explicit config over the env override and the default", () => {
    process.env[envKey] = "777"
    expect(evaluateMemory(500, { max_rss_mb: 1000 }).limitMb).toBe(1000)
    expect(evaluateMemory(500).limitMb).toBe(777)
    delete process.env[envKey]
    expect(evaluateMemory(500).limitMb).toBeGreaterThanOrEqual(MIN_DEFAULT_RSS_MB)
  })

  test("classifies ok, warn and exceeded at the configured threshold", () => {
    const budget = { max_rss_mb: 1000, warn_at_percent: 80 }
    expect(evaluateMemory(100, budget).status).toBe("ok")
    expect(evaluateMemory(800, budget).status).toBe("warn")
    expect(evaluateMemory(999, budget).status).toBe("warn")
    expect(evaluateMemory(1000, budget).status).toBe("exceeded")
    expect(evaluateMemory(1500, budget).status).toBe("exceeded")
    expect(evaluateMemory(1500, budget).percent).toBeCloseTo(150)
  })

  test("describes the numbers a user can act on", () => {
    expect(describeMemory(evaluateMemory(1200, { max_rss_mb: 1000 }))).toBe("1200 of 1000 MiB used (120%)")
  })

  test("samples the real process RSS", () => {
    expect(sampleRssMb()).toBeGreaterThan(0)
  })

  test("reports a usable system-memory snapshot", () => {
    const system = systemMemory()
    expect(system.totalMb).toBeGreaterThan(0)
    expect(system.freeMb).toBeGreaterThanOrEqual(0)
    expect(system.freeMb).toBeLessThanOrEqual(system.totalMb)
  })

  test("derives an independent, larger default ceiling for indexing", () => {
    expect(defaultIndexingMaxRssMb(8 * 1024)).toBe(4096)
    expect(defaultIndexingMaxRssMb(16 * 1024)).toBe(MAX_INDEXING_RSS_MB)
    expect(defaultIndexingMaxRssMb(1 * 1024)).toBe(MIN_INDEXING_RSS_MB)
    expect(defaultIndexingMaxRssMb(Number.NaN)).toBe(4096)
    expect(resolveIndexingMemory()).toEqual({
      limitMb: defaultIndexingMaxRssMb(),
      minHeadroomMb: 256,
    })
    expect(resolveIndexingMemory({ maxRssMb: 3072, minHeadroomMb: 512 })).toEqual({
      limitMb: 3072,
      minHeadroomMb: 512,
    })
  })
})

describe("container memory ceiling", () => {
  const proc = "0::/user.slice/user-1000.slice/user@1000.service/harness.slice/run-p1.scope\n"
  const fakeFs = (files: Record<string, string>) => (path: string) => {
    const found = files[path]
    if (found === undefined) throw new Error(`ENOENT: ${path}`)
    return found
  }
  const probe = (high: string | undefined) =>
    cgroupMemoryHighMb({
      readFile: fakeFs({
        "/proc/self/cgroup.test": proc,
        "/cgroup.test/user.slice/user-1000.slice/user@1000.service/harness.slice/run-p1.scope/memory.high":
          high ?? "",
      }),
      procSelfCgroup: "/proc/self/cgroup.test",
      cgroupRoot: "/cgroup.test",
    })

  test("reads memory.high from the process's cgroup v2 scope", () => {
    // 13297205248 bytes is the live harness share measured on 2026-11-11.
    expect(probe("13297205248")).toBe(12681)
  })

  test("treats an unset ceiling, a missing file and cgroup v1 as no container limit", () => {
    expect(probe("max")).toBeUndefined()
    expect(probe(undefined)).toBeUndefined()
    expect(
      cgroupMemoryHighMb({
        readFile: fakeFs({ "/proc/self/cgroup.v1": "12:memory:/user.slice\n" }),
        procSelfCgroup: "/proc/self/cgroup.v1",
        cgroupRoot: "/cgroup.test",
      }),
    ).toBeUndefined()
    expect(
      cgroupMemoryHighMb({
        readFile: fakeFs({ "/proc/self/cgroup.missing": proc }),
        procSelfCgroup: "/proc/self/cgroup.missing",
        cgroupRoot: "/nope",
      }),
    ).toBeUndefined()
  })

  test("keeps headroom below the container ceiling, never below the minimum", () => {
    expect(containerMaxRssMb(12680)).toBe(12680 - CGROUP_HEADROOM_MB)
    expect(containerMaxRssMb(MIN_DEFAULT_RSS_MB)).toBe(MIN_DEFAULT_RSS_MB)
    expect(containerMaxRssMb(undefined)).toBeUndefined()
    expect(containerMaxRssMb(Number.NaN)).toBeUndefined()
    expect(containerMaxRssMb(0)).toBeUndefined()
  })

  test("resolves the ceiling: config > env > container > unbounded", () => {
    expect(resolveMemoryLimitMb({ config: { max_rss_mb: 1000 }, env: "777", containerMb: 12680 })).toBe(1000)
    expect(resolveMemoryLimitMb({ env: "777", containerMb: 12680 })).toBe(777)
    expect(resolveMemoryLimitMb({ env: undefined, containerMb: 12680 })).toBe(12680)
    delete process.env[envKey]
    expect(resolveMemoryLimitMb({ containerMb: null })).toBe(Number.POSITIVE_INFINITY)
  })

  test("an explicit override still caps a host without a container", () => {
    delete process.env[envKey]
    expect(resolveMemoryLimitMb({ containerMb: null, config: { max_rss_mb: 1000 } })).toBe(1000)
    expect(resolveMemoryLimitMb({ containerMb: null, env: "777" })).toBe(777)
  })

  test("a 2 GiB process is admitted inside a 13 GiB scope (the 2026-11-11 paralysis)", () => {
    const limitMb = containerMaxRssMb(probe("13297205248"))
    const evaluation = evaluateMemory(2071, undefined, limitMb)
    expect(evaluation.status).toBe("ok")
    expect(evaluation.limitMb).toBeGreaterThan(12000)
  })

  test("without a container no ceiling is invented: a 3 GiB session is admitted", () => {
    const evaluation = evaluateMemory(3072, undefined, null)
    expect(evaluation.limitMb).toBe(Number.POSITIVE_INFINITY)
    expect(evaluation.status).toBe("ok")
    expect(evaluation.percent).toBe(0)
    expect(describeMemory(evaluation)).toContain("no ceiling")
  })
})

describe("memory budget surrender policy", () => {
  const clock = { now: 0 }

  test("drops idle caches at the warn threshold and warns once", async () => {
    const warnings: string[] = []
    const reliefs: string[] = []
    let rss = 850
    const controller = createMemoryBudget({
      rssMb: () => rss,
      now: () => clock.now,
      gc: () => {},
      warn: (message) => warnings.push(message),
      info: () => {},
    })
    controller.configure({ max_rss_mb: 1000, warn_at_percent: 80 })
    controller.registerRelief("indexing", () => {
      reliefs.push("indexing")
      rss = 700 // cache release really moved RSS
    })
    controller.registerRelief("mcp", () => {
      reliefs.push("mcp")
    })

    const evaluation = await controller.check()
    expect(evaluation.status).toBe("ok")
    expect(reliefs).toEqual(["indexing", "mcp"])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("Memory budget warning")
    expect(controller.state().blocked).toBe(false)
  })

  test("releases caches, forces GC and refuses heavy subsystems while over the ceiling", async () => {
    const warnings: string[] = []
    const actions: string[] = []
    let rss = 1200
    const controller = createMemoryBudget({
      rssMb: () => rss,
      now: () => clock.now,
      gc: () => actions.push("gc"),
      warn: (message) => warnings.push(message),
      info: () => {},
    })
    controller.configure({ max_rss_mb: 1000, warn_at_percent: 80 })
    controller.registerRelief("indexing", () => actions.push("relief:indexing"))

    const evaluation = await controller.check()
    expect(evaluation.status).toBe("exceeded")
    expect(actions).toEqual(["relief:indexing", "gc"])
    expect(controller.state().blocked).toBe(true)
    expect(warnings.at(-1)).toContain("refusing to start new heavy subsystems")

    const guard = controller.guardHeavy("code indexing")
    expect(guard.ok).toBe(false)
    expect(guard.reason).toContain("1200 of 1000 MiB")
    expect(guard.reason).toContain("code indexing")

    // Relief freed enough: the next live guard and check recover.
    rss = 500
    expect(controller.guardHeavy("code indexing")).toEqual(
      expect.objectContaining({ ok: true, evaluation: expect.objectContaining({ status: "ok" }) }),
    )
    expect((await controller.check()).status).toBe("ok")
    expect(controller.state().blocked).toBe(false)
    expect(warnings.filter((message) => message.includes("refusing"))).toHaveLength(1)
  })

  test("indexing admission uses its own ceiling instead of the process ceiling", () => {
    const controller = createMemoryBudget({
      rssMb: () => 2194,
      now: () => clock.now,
      gc: () => {},
      warn: () => {},
      info: () => {},
    })
    controller.configure({ max_rss_mb: 1981, warn_at_percent: 80 })

    // The process is already over its small default; indexing still has room
    // under its independent 4 GiB admission budget.
    const admitted = controller.guardHeavy("code indexing", { limitMb: 4096, minHeadroomMb: 256 })
    expect(admitted.ok).toBe(true)
    expect(admitted.headroomMb).toBe(1902)

    const rejected = controller.guardHeavy("code indexing", {
      limitMb: 2300,
      minHeadroomMb: 256,
      hint: "Existing index data is preserved.",
    })
    expect(rejected.ok).toBe(false)
    expect(rejected.reason).toContain("headroom")
    expect(rejected.reason).toContain("Existing index data is preserved")
  })

  test("without a container a 3 GiB session is not refused as a heavy subsystem", () => {
    const controller = createMemoryBudget({
      rssMb: () => 3072,
      containerMb: null,
      now: () => clock.now,
      gc: () => {},
      warn: () => {},
      info: () => {},
    })
    const guard = controller.guardHeavy("a subagent")
    expect(guard.ok).toBe(true)
    expect(guard.evaluation.limitMb).toBe(Number.POSITIVE_INFINITY)
    expect(guard.headroomMb).toBe(Number.POSITIVE_INFINITY)
  })

  test("does not re-run relief on every check within the cooldown", async () => {
    let calls = 0
    const controller = createMemoryBudget({
      rssMb: () => 850,
      now: () => clock.now,
      gc: () => {},
      warn: () => {},
      info: () => {},
    })
    controller.configure({ max_rss_mb: 1000, warn_at_percent: 80 })
    controller.registerRelief("indexing", () => {
      calls += 1
    })

    await controller.check()
    expect(calls).toBe(1)
    clock.now += 1_000
    await controller.check()
    expect(calls).toBe(1)
    clock.now += 30_000
    await controller.check()
    expect(calls).toBe(2)
  })

  test("a failing relief hook cannot abort the policy", async () => {
    const warnings: string[] = []
    let secondRan = false
    const controller = createMemoryBudget({
      rssMb: () => 1200,
      now: () => clock.now,
      gc: () => {},
      warn: (message) => warnings.push(message),
      info: () => {},
    })
    controller.configure({ max_rss_mb: 1000 })
    controller.registerRelief("broken", () => {
      throw new Error("boom")
    })
    controller.registerRelief("healthy", () => {
      secondRan = true
    })

    const evaluation = await controller.check()
    expect(evaluation.status).toBe("exceeded")
    expect(secondRan).toBe(true)
    expect(warnings.some((message) => message.includes("relief hook failed"))).toBe(false)
  })
})

describe("budget config schema", () => {
  test("accepts max_rss_mb alongside the cost caps", () => {
    const config = Schema.decodeUnknownSync(Config.Info)({
      budget: { max_cost_usd: 10, max_rss_mb: 768 },
    })
    expect(config.budget?.max_cost_usd).toBe(10)
    expect(config.budget?.max_rss_mb).toBe(768)
  })

  test("indexing has an independent memory budget", () => {
    const config = Schema.decodeUnknownSync(Config.Info)({
      indexing: { enabled: true, maxRssMb: 4096, minHeadroomMb: 512 },
    })
    expect(config.indexing?.maxRssMb).toBe(4096)
    expect(config.indexing?.minHeadroomMb).toBe(512)
  })
})
