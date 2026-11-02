import { afterEach, describe, expect, test } from "bun:test"
import fs from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { DevModeOutcome } from "@nocowboy/telemetry"
import {
  DEV_MODE_EVENTS_FILE,
  DEV_MODE_STATS_FILE,
  buildStatsDevView,
  classifyDevTurn,
  devModeEnvEnabled,
  emptyDevModeStats,
  modelFamily,
  readDevModeStats,
  recordDevTurn,
  type DevModeTurnSignals,
} from "../../src/nocowboy/session-metrics"

const roots: string[] = []

function tempRoot(): string {
  const root = fs.mkdtempSync(join(tmpdir(), "nocowboy-dev-mode-"))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function signals(overrides: Partial<DevModeTurnSignals> = {}): DevModeTurnSignals {
  return { starts: 1, calls: 1, invalidCalls: 0, failedCalls: 0, results: 1, denied: 0, ...overrides }
}

function record(root: string, overrides: Partial<Parameters<typeof recordDevTurn>[0]> = {}) {
  return recordDevTurn({
    enabled: true,
    sessionID: "ses_test",
    providerID: "deepseek",
    modelID: "deepseek-chat",
    outcome: DevModeOutcome.Clean,
    signals: signals(),
    root,
    now: 1_700_000_000_000,
    ...overrides,
  })
}

describe("dev mode classification", () => {
  test("buckets model families, Chinese families first", () => {
    expect(modelFamily({ providerID: "deepseek", modelID: "deepseek-chat" })).toBe("deepseek")
    expect(modelFamily({ providerID: "moonshot", modelID: "kimi-k2" })).toBe("kimi")
    expect(modelFamily({ providerID: "alibaba", modelID: "qwen3-coder" })).toBe("qwen")
    expect(modelFamily({ providerID: "zai", modelID: "glm-4.6" })).toBe("glm")
    expect(modelFamily({ providerID: "openrouter", modelID: "deepseek/deepseek-chat" })).toBe("deepseek")
    expect(modelFamily({ providerID: "anthropic", modelID: "claude-sonnet-4" })).toBe("claude")
    expect(modelFamily({ providerID: "local", modelID: "unknown-model" })).toBe("other")
  })

  test("every outcome tag is reachable", () => {
    expect(classifyDevTurn(signals())).toBe(DevModeOutcome.Clean)
    expect(classifyDevTurn(signals({ failedCalls: 1, results: 0 }))).toBe(DevModeOutcome.Loose)
    expect(classifyDevTurn(signals({ calls: 0, starts: 0, results: 0 }))).toBe(DevModeOutcome.NoCall)
    expect(classifyDevTurn(signals({ invalidCalls: 1 }))).toBe(DevModeOutcome.Malformed)
    expect(classifyDevTurn(signals({ calls: 0, starts: 1, results: 0 }))).toBe(DevModeOutcome.Malformed)
  })

  test("reads the env flag the same way the runtime does", () => {
    expect(devModeEnvEnabled({ NOCOWBOY_DEV_MODE: "1" })).toBe(true)
    expect(devModeEnvEnabled({ NOCOWBOY_DEV_MODE: "true" })).toBe(true)
    expect(devModeEnvEnabled({ NOCOWBOY_DEV_MODE: "0" })).toBe(false)
    expect(devModeEnvEnabled({})).toBe(false)
  })
})

describe("dev mode collection", () => {
  test("flag off performs no file I/O and creates nothing", () => {
    const root = join(tempRoot(), "never-created")
    recordDevTurn({
      enabled: false,
      sessionID: "ses_test",
      providerID: "deepseek",
      modelID: "deepseek-chat",
      outcome: DevModeOutcome.Clean,
      signals: signals(),
      root,
    })
    expect(fs.existsSync(root)).toBe(false)
  })

  test("flag on appends JSONL and aggregates stats.json", () => {
    const root = tempRoot()
    record(root)
    record(root, {
      providerID: "moonshot",
      modelID: "kimi-k2",
      outcome: DevModeOutcome.Loose,
      signals: signals({ calls: 2, invalidCalls: 0, failedCalls: 1, results: 1 }),
    })

    const lines = fs.readFileSync(join(root, DEV_MODE_EVENTS_FILE), "utf8").trim().split("\n")
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]).outcome).toBe("clean")

    const stats = readDevModeStats({ root })
    expect(stats.totals.turns).toBe(2)
    expect(stats.totals.toolCalls).toBe(3)
    expect(stats.totals.successfulToolCalls).toBe(2)
    expect(stats.totals.outcomes.clean).toBe(1)
    expect(stats.totals.outcomes.loose).toBe(1)
    expect(stats.families.deepseek.turns).toBe(1)
    expect(stats.families.kimi.successfulToolCalls).toBe(1)
  })

  test("captures malformed tool errors with model family", () => {
    const root = tempRoot()
    record(root, {
      providerID: "zai",
      modelID: "glm-4.6",
      outcome: DevModeOutcome.Malformed,
      signals: signals({ invalidCalls: 1, results: 0 }),
      parseErrors: [{ tool: "bash", error: "Invalid tool input: expected object" }],
    })

    const stats = readDevModeStats({ root })
    expect(stats.totals.outcomes.malformed).toBe(1)
    expect(stats.totals.successfulToolCalls).toBe(0)
    expect(stats.recentParseErrors).toHaveLength(1)
    expect(stats.recentParseErrors[0].family).toBe("glm")
    expect(stats.recentParseErrors[0].tool).toBe("bash")
    expect(stats.recentParseErrors[0].error).toContain("Invalid tool input")
  })
})

describe("dev mode atomic writes", () => {
  test("a failing rename leaves the previous stats.json intact and cleans the temp file", () => {
    const root = tempRoot()
    record(root)
    const statsPath = join(root, DEV_MODE_STATS_FILE)
    const before = fs.readFileSync(statsPath, "utf8")

    record(root, {
      providerID: "moonshot",
      modelID: "kimi-k2",
      io: {
        renameSync: () => {
          throw new Error("simulated crash before rename")
        },
      },
    })

    expect(fs.readFileSync(statsPath, "utf8")).toBe(before)
    const leftovers = fs.readdirSync(root).filter((file) => file.includes(".tmp-"))
    expect(leftovers).toEqual([])
    // The event itself was appended, so the next read recovers it.
    expect(fs.readFileSync(join(root, DEV_MODE_EVENTS_FILE), "utf8").trim().split("\n")).toHaveLength(2)
    expect(readDevModeStats({ root }).totals.turns).toBe(2)
  })

  test("a failing stats write leaves the previous stats.json intact", () => {
    const root = tempRoot()
    record(root)
    const statsPath = join(root, DEV_MODE_STATS_FILE)
    const before = fs.readFileSync(statsPath, "utf8")

    record(root, {
      io: {
        writeFileSync: () => {
          throw new Error("simulated disk full")
        },
      },
    })

    expect(fs.readFileSync(statsPath, "utf8")).toBe(before)
    expect(readDevModeStats({ root }).totals.turns).toBe(2)
  })

  test("a truncated final JSONL line is ignored, earlier events survive", () => {
    const root = tempRoot()
    record(root)
    fs.appendFileSync(join(root, DEV_MODE_EVENTS_FILE), '{"type":"turn","outcome":')

    const stats = readDevModeStats({ root })
    expect(stats.totals.turns).toBe(1)
  })
})

describe("dev mode panel view model", () => {
  test("renders aggregates per model family", () => {
    const stats = emptyDevModeStats()
    stats.totals = {
      turns: 3,
      toolCalls: 4,
      successfulToolCalls: 3,
      successRate: 0.75,
      outcomes: { clean: 2, loose: 1, "no-call": 0, malformed: 0 },
    }
    stats.families = {
      deepseek: {
        turns: 2,
        toolCalls: 3,
        successfulToolCalls: 2,
        successRate: 2 / 3,
        outcomes: { clean: 1, loose: 1, "no-call": 0, malformed: 0 },
      },
      kimi: {
        turns: 1,
        toolCalls: 1,
        successfulToolCalls: 1,
        successRate: 1,
        outcomes: { clean: 1, loose: 0, "no-call": 0, malformed: 0 },
      },
    }
    stats.recentParseErrors = [
      { time: 1, providerID: "deepseek", modelID: "deepseek-chat", family: "deepseek", tool: "bash", error: "bad json" },
    ]

    const view = buildStatsDevView(stats, { collecting: true })
    expect(view.collecting).toBe(true)
    expect(view.turns).toBe(3)
    expect(view.toolCalls).toBe(4)
    expect(view.share).toBeCloseTo(0.75)
    expect(view.families.map((family) => family.family)).toEqual(["deepseek", "kimi"])
    expect(view.families[0].share).toBeCloseTo(2 / 3)
    expect(view.recentParseErrors).toHaveLength(1)

    const off = buildStatsDevView(stats)
    expect(off.collecting).toBe(false)
  })
})
