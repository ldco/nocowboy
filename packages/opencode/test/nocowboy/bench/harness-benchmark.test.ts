// Harness benchmark contract: the task set, the fixtures, the schema and the
// published report. Everything here is deterministic and offline; a live harness
// run (a model call) is deliberately out of scope for a unit test.

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  BENCH_TASKS,
  DEFAULT_REPORT_DATE,
  HARNESSES,
  MODEL_SNAPSHOT_PLACEHOLDER,
  TASK_SET_FINGERPRINT,
  buildMatrix,
  buildResultSet,
  cliPaths,
  collectFailures,
  parseCheckReport,
  parseResultSet,
  renderReport,
  reproductionCommand,
  taskSetFingerprint,
  validateFixtures,
  validateResultSet,
  validateRunResult,
  validateTasks,
  type ResultSet,
  type RunResult,
  type TaskResult,
} from "../../../../../scripts/bench/index"

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url))
const FIXTURES = join(REPO_ROOT, "scripts", "bench", "fixtures")
const RAW_PATH = join(REPO_ROOT, "docs", "analysis", "harness-benchmark-" + DEFAULT_REPORT_DATE + ".json")
const MD_PATH = join(REPO_ROOT, "docs", "analysis", "harness-benchmark-" + DEFAULT_REPORT_DATE + ".md")

function taskResult(overrides: Partial<TaskResult> = {}): TaskResult {
  return {
    taskId: "bugfix-inclusive-range",
    kind: "bugfix",
    status: "pass",
    checksPassed: 4,
    checksTotal: 4,
    humanInterventions: 0,
    tokensInput: 0,
    tokensOutput: 0,
    costUsd: 0,
    wallTimeMs: 10,
    contextProbesPassed: 0,
    contextProbesTotal: 0,
    defectsExpected: 0,
    defectsFound: 0,
    auditFalsePositives: 0,
    notes: "unit test",
    ...overrides,
  }
}

function runResult(overrides: Partial<RunResult> = {}): RunResult {
  return {
    schemaVersion: 1,
    harness: "nocowboy",
    harnessVersion: "test",
    label: "unit test run",
    control: false,
    provenance: "dry-run-mocked",
    model: { id: "deepseek/deepseek-chat", snapshot: MODEL_SNAPSHOT_PLACEHOLDER },
    sampling: { temperature: 0.2, maxOutputTokens: 1024, maxTurns: 5, timeoutMs: 1000 },
    startedAt: "2026-11-09T00:00:00.000Z",
    finishedAt: "2026-11-09T00:00:01.000Z",
    environment: { platform: "linux", arch: "x64", bun: "1.3.14" },
    tasks: [taskResult()],
    notes: "mocked agent: no model call",
    ...overrides,
  }
}

function recorded(overrides: Partial<RunResult> = {}): RunResult {
  return runResult({
    provenance: "manual-recorded",
    model: { id: "deepseek/deepseek-chat", snapshot: "deepseek-chat-2026-11-01" },
    attestation: { recordedBy: "unit test", recordedAt: "2026-11-09T00:00:00.000Z", method: "manual protocol" },
    notes: "recorded on linux x64",
    ...overrides,
  })
}

describe("task set", () => {
  it("declares one task per required kind and a unique id", () => {
    expect(validateTasks()).toEqual([])
    expect(BENCH_TASKS).toHaveLength(7)
    expect(new Set(BENCH_TASKS.map((task) => task.kind)).size).toBe(7)
  })

  it("is pinned by the published fingerprint", () => {
    expect(TASK_SET_FINGERPRINT).toMatch(/^[0-9a-f]{64}$/)
    expect(taskSetFingerprint()).toBe(TASK_SET_FINGERPRINT)
  })

  it("fixes the same model and sampling for every harness", () => {
    for (const task of BENCH_TASKS) {
      expect(task.model.id).toBe("deepseek/deepseek-chat")
      expect(task.model.snapshot).toBe(MODEL_SNAPSHOT_PLACEHOLDER)
      expect(task.sampling.maxTurns).toBeGreaterThan(0)
    }
  })
})

describe("fixtures", () => {
  it("ships a repo, a prompt, a solution and a hidden grader for every task", async () => {
    expect(await validateFixtures(FIXTURES)).toEqual([])
  })
})

describe("matrix", () => {
  it("reports every declared harness and marks each one without a run unavailable", () => {
    const matrix = buildMatrix([])
    expect(matrix.map((row) => row.id)).toEqual(HARNESSES.map((harness) => harness.id))
    expect(matrix.every((row) => row.status === "unavailable")).toBe(true)
    expect(matrix.every((row) => Boolean(row.reason?.trim()))).toBe(true)
  })

  it("promotes only a manual-recorded run to measured", () => {
    const matrix = buildMatrix([recorded()])
    expect(matrix.find((row) => row.id === "nocowboy")?.status).toBe("measured")
    expect(matrix.filter((row) => row.status === "unavailable")).toHaveLength(HARNESSES.length - 1)
  })

  it("keeps a mocked run as dry-run, never measured", () => {
    const matrix = buildMatrix([runResult()])
    expect(matrix.find((row) => row.id === "nocowboy")?.status).toBe("dry-run")
  })

  it("never lets a control run stand in for a harness result", () => {
    const matrix = buildMatrix([recorded({ control: true })])
    expect(matrix.find((row) => row.id === "nocowboy")?.status).toBe("unavailable")
  })
})

describe("schema", () => {
  it("accepts a mocked dry run", () => {
    expect(validateRunResult(runResult())).toEqual([])
  })

  it("refuses tokens or cost on a mocked run", () => {
    const errors = validateRunResult(runResult({ tasks: [taskResult({ tokensInput: 10 })] }))
    expect(errors.join("\n")).toContain("fabricated measurement")
  })

  it("requires an attestation and a resolved snapshot for a measured run", () => {
    const missing = recorded({ attestation: undefined })
    expect(validateRunResult(missing).join("\n")).toContain("attestation")
    const placeholder = recorded({ model: { id: "deepseek/deepseek-chat", snapshot: MODEL_SNAPSHOT_PLACEHOLDER } })
    expect(validateRunResult(placeholder).join("\n")).toContain("resolve the model snapshot")
  })

  it("refuses a task result that contradicts itself", () => {
    expect(validateRunResult(runResult({ tasks: [taskResult({ checksPassed: 1, checksTotal: 0 })] })).length).toBeGreaterThan(0)
    expect(validateRunResult(runResult({ tasks: [taskResult({ status: "fail" })] })).join("\n")).toContain("failure message")
    expect(validateRunResult(runResult({ tasks: [taskResult({ status: "pass", checksPassed: 0, checksTotal: 0 })] })).length).toBeGreaterThan(0)
  })

  it("derives the matrix and the failure list instead of trusting the file", () => {
    const set = buildResultSet({
      date: "2026-11-09",
      command: "bun run scripts/bench/cli.ts --dry-run --date 2026-11-09",
      generatedAt: "2026-11-09T00:00:02.000Z",
      runs: [runResult()],
    })
    expect(validateResultSet(set)).toEqual([])
    const tampered = { ...set, matrix: [] }
    expect(validateResultSet(tampered).join("\n")).toContain("matrix does not match the runs")
  })

  it("publishes every failed task", () => {
    const set = buildResultSet({
      date: "2026-11-09",
      command: "bun run scripts/bench/cli.ts --dry-run --date 2026-11-09",
      generatedAt: "2026-11-09T00:00:02.000Z",
      runs: [runResult({ tasks: [taskResult({ status: "fail", checksPassed: 1, failure: "range(1, 4) returns 5 elements" })] })],
    })
    expect(collectFailures(set.runs)).toHaveLength(1)
    expect(set.failures).toEqual(collectFailures(set.runs))
  })
})

describe("grader protocol", () => {
  it("parses the single BENCH_CHECK line", () => {
    const report = parseCheckReport("noise\nBENCH_CHECK {\"checks\":[{\"name\":\"a\",\"ok\":true}],\"probesTotal\":5,\"probesPassed\":5}")
    expect(report?.checks).toEqual([{ name: "a", ok: true }])
    expect(report?.probesPassed).toBe(5)
  })

  it("returns nothing for a missing or malformed line", () => {
    expect(parseCheckReport("no line here")).toBeUndefined()
    expect(parseCheckReport("BENCH_CHECK not-json")).toBeUndefined()
    expect(parseCheckReport("BENCH_CHECK {\"checks\":[{\"name\":\"a\"}]}")).toBeUndefined()
    expect(parseCheckReport("BENCH_CHECK {\"checks\":[]}")).toEqual({ checks: [] })
  })
})

describe("published report", () => {
  it("points at the raw data it was generated from", () => {
    const set = buildResultSet({
      date: "2026-11-09",
      command: "bun run scripts/bench/cli.ts --dry-run --date 2026-11-09",
      generatedAt: "2026-11-09T00:00:02.000Z",
      runs: [runResult()],
    })
    const md = renderReport(set)
    expect(md).toContain("docs/analysis/harness-benchmark-2026-11-09.json")
    expect(md).toContain(set.payloadSha256)
    expect(md).toContain("## Methodology")
    expect(md).toContain("## Environment")
    expect(md).toContain("## Limitations")
    expect(md).toContain("## Metric coverage")
    for (const harness of HARNESSES) expect(md).toContain(harness.name)
  })

  it("marks every harness without a model run as not measured", () => {
    const set = buildResultSet({
      date: "2026-11-09",
      command: "bun run scripts/bench/cli.ts --dry-run --date 2026-11-09",
      generatedAt: "2026-11-09T00:00:02.000Z",
      runs: [runResult()],
    })
    const md = renderReport(set)
    expect(md).toContain("not measured —")
    expect(md).toContain("no model calls")
  })

  it("renders the same bytes from the same data", () => {
    const input = { date: "2026-11-09", command: "bun run scripts/bench/cli.ts --dry-run --date 2026-11-09", generatedAt: "2026-11-09T00:00:02.000Z", runs: [runResult()] }
    expect(renderReport(buildResultSet(input))).toBe(renderReport(buildResultSet(input)))
    expect(buildResultSet(input).payloadSha256).toBe(buildResultSet(input).payloadSha256)
  })

  it("builds the one reproduction command and the published paths", () => {
    expect(reproductionCommand("2026-11-09")).toBe("bun run scripts/bench/cli.ts --dry-run --date 2026-11-09")
    const paths = cliPaths("2026-11-09", REPO_ROOT)
    expect(paths.md).toBe(MD_PATH)
    expect(paths.json).toBe(RAW_PATH)
  })
})

describe("committed benchmark", () => {
  it("publishes raw data that satisfies the schema", () => {
    const set: ResultSet = parseResultSet(readFileSync(RAW_PATH, "utf8"))
    expect(validateResultSet(set)).toEqual([])
    expect(set.date).toBe(DEFAULT_REPORT_DATE)
    expect(set.command).toBe(reproductionCommand(DEFAULT_REPORT_DATE))
  })

  it("keeps the published report byte-identical to its raw data", () => {
    const set = parseResultSet(readFileSync(RAW_PATH, "utf8"))
    expect(readFileSync(MD_PATH, "utf8")).toBe(renderReport(set))
  })

  it("records no fabricated model measurement", () => {
    const set = parseResultSet(readFileSync(RAW_PATH, "utf8"))
    for (const run of set.runs) {
      if (run.provenance !== "manual-recorded") {
        for (const task of run.tasks) {
          expect(task.tokensInput).toBe(0)
          expect(task.tokensOutput).toBe(0)
          expect(task.costUsd).toBe(0)
        }
      }
    }
    for (const row of set.matrix) {
      if (row.status === "unavailable") expect(row.reason?.trim()).toBeTruthy()
    }
  })
})
