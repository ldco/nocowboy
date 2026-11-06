import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runReport, type AuditIO } from "../../../../src/cli/cmd/audit"
import { renderText } from "../../../../src/nocowboy/audit/report"
import { deriveMetrics, compareMetric, mean } from "../../../../src/nocowboy/audit/metrics/compute"
import {
  AuditMetricsHistory,
  MetricsHistoryError,
  createDefaultMetricsHistory,
  createFileHistoryStore,
  createMemoryHistoryStore,
  defaultMetricsHistoryPath,
  parseMetricsHistory,
  serializeMetricsHistory,
  validateAuditRunRecord,
} from "../../../../src/nocowboy/audit/metrics/history"
import { buildMetricsReport, renderMetrics } from "../../../../src/nocowboy/audit/metrics/report"
import type { AuditRunRecord } from "../../../../src/nocowboy/audit/metrics/types"
import { finding } from "../fixtures"
import { validateSarif } from "../sarif-validator"
import { runRecord } from "./fixtures"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-audit-metrics-"))
  roots.push(dir)
  return dir
}

function capture(): { io: AuditIO; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return {
    io: { out: (text) => out.push(text), err: (text) => err.push(text) },
    out,
    err,
  }
}

const historyRuns: AuditRunRecord[] = [
  runRecord({
    id: "r1",
    at: "2026-11-01T00:00:00.000Z",
    findings: 10,
    falsePositives: 5,
    escapedDefects: 3,
    caughtDefects: 7,
    adversarialTotal: 4,
    adversarialConfirmed: 2,
  }),
  runRecord({
    id: "r2",
    at: "2026-11-02T00:00:00.000Z",
    findings: 10,
    falsePositives: 3,
    escapedDefects: 2,
    caughtDefects: 8,
    adversarialTotal: 4,
    adversarialConfirmed: 3,
  }),
  runRecord({
    id: "r3",
    at: "2026-11-03T00:00:00.000Z",
    findings: 10,
    falsePositives: 2,
    escapedDefects: 1,
    caughtDefects: 9,
    adversarialTotal: 4,
    adversarialConfirmed: 4,
  }),
  runRecord({
    id: "r4",
    at: "2026-11-04T00:00:00.000Z",
    findings: 10,
    falsePositives: 1,
    escapedDefects: 0,
    caughtDefects: 10,
    adversarialTotal: 5,
    adversarialConfirmed: 4,
  }),
]

describe("metric arithmetic", () => {
  test("derives DER, ADR and FPSR from a run's counters", () => {
    const metrics = deriveMetrics(
      runRecord({
        escapedDefects: 1,
        caughtDefects: 3,
        adversarialTotal: 4,
        adversarialConfirmed: 2,
        findings: 20,
        falsePositives: 1,
      }),
    )
    expect(metrics.der).toEqual({ value: 0.25, numerator: 1, denominator: 4 })
    expect(metrics.adr).toEqual({ value: 0.5, numerator: 2, denominator: 4 })
    expect(metrics.fpsr).toEqual({ value: 0.05, numerator: 1, denominator: 20 })
  })

  test("an empty denominator is undefined, not zero", () => {
    const metrics = deriveMetrics(
      runRecord({
        escapedDefects: 0,
        caughtDefects: 0,
        adversarialTotal: 0,
        adversarialConfirmed: 0,
        findings: 0,
        falsePositives: 0,
      }),
    )
    expect(metrics.der.value).toBeNull()
    expect(metrics.adr.value).toBeNull()
    expect(metrics.fpsr.value).toBeNull()
  })

  test("mean ignores undefined values", () => {
    expect(mean([0.2, null, 0.4])).toBeCloseTo(0.3)
    expect(mean([null])).toBeNull()
  })

  test("trend follows each metric's preferred direction", () => {
    expect(compareMetric("der", 0.1, 0.3).trend).toBe("improving")
    expect(compareMetric("der", 0.3, 0.1).trend).toBe("worsening")
    expect(compareMetric("adr", 0.8, 0.5).trend).toBe("improving")
    expect(compareMetric("adr", 0.5, 0.8).trend).toBe("worsening")
    expect(compareMetric("fpsr", 0.2, 0.2).trend).toBe("stable")
    expect(compareMetric("fpsr", null, 0.2).trend).toBe("unknown")
    expect(compareMetric("fpsr", 0.2, null).trend).toBe("unknown")
  })
})

describe("metrics report and baseline", () => {
  test("compares the latest run with the mean of the prior window", () => {
    const report = buildMetricsReport(historyRuns, { baselineWindow: 2 })
    expect(report.run.id).toBe("r4")
    expect(report.historySize).toBe(4)
    expect(report.baseline.runs).toBe(2)
    expect(report.baseline.der).toBeCloseTo(0.15)
    expect(report.baseline.adr).toBeCloseTo(0.875)
    expect(report.baseline.fpsr).toBeCloseTo(0.25)
    expect(report.comparison.der.trend).toBe("improving")
    expect(report.comparison.adr.trend).toBe("worsening")
    expect(report.comparison.fpsr.trend).toBe("improving")
  })

  test("can report on an earlier run and defaults to five prior runs", () => {
    const report = buildMetricsReport(historyRuns, { runId: "r2" })
    expect(report.run.id).toBe("r2")
    expect(report.baseline.runs).toBe(1)
    expect(report.baseline.der).toBeCloseTo(0.3)
    expect(buildMetricsReport(historyRuns).baseline.runs).toBe(3)
  })

  test("an empty history and an unknown run id are rejected", () => {
    expect(() => buildMetricsReport([])).toThrow("history is empty")
    expect(() => buildMetricsReport(historyRuns, { runId: "missing" })).toThrow("unknown audit run id")
    expect(() => buildMetricsReport(historyRuns, { baselineWindow: 0 })).toThrow("positive integer")
  })

  test("renders current metrics, the baseline and the trend", () => {
    const text = renderMetrics(buildMetricsReport(historyRuns, { baselineWindow: 2 }))
    expect(text).toContain("audit metrics: run r4")
    expect(text).toContain("DER")
    expect(text).toContain("ADR")
    expect(text).toContain("FPSR")
    expect(text).toContain("baseline: 2 prior run(s)")
    expect(text).toContain("improving")
    expect(text).toContain("worsening")
    expect(text).toContain("history: 4 run(s)")
  })

  test("the audit text report carries the metrics block", () => {
    const text = renderText([], { metrics: buildMetricsReport(historyRuns) })
    expect(text).toContain("audit: no findings")
    expect(text).toContain("audit metrics: run r4")
  })
})

describe("persisted metrics history", () => {
  test("records runs and computes the report from the store", () => {
    const history = new AuditMetricsHistory(createMemoryHistoryStore([historyRuns[0]!]))
    history.record(historyRuns[1]!)
    history.record(historyRuns[2]!)
    expect(history.runs().map((run) => run.id)).toEqual(["r1", "r2", "r3"])
    expect(history.report().run.id).toBe("r3")
    expect(history.report().baseline.runs).toBe(2)
  })

  test("refuses a duplicate run id instead of double-weighting the trend", () => {
    const history = new AuditMetricsHistory(createMemoryHistoryStore([historyRuns[0]!]))
    expect(() => history.record(historyRuns[0]!)).toThrow("duplicate audit run id")
  })

  test("rejects malformed records at the trust boundary", () => {
    expect(() => validateAuditRunRecord({ ...historyRuns[0]!, findings: -1 })).toThrow("non-negative integer")
    expect(() => validateAuditRunRecord({ ...historyRuns[0]!, falsePositives: 11 })).toThrow("more false positives")
    expect(() => validateAuditRunRecord({ ...historyRuns[0]!, adversarialConfirmed: 9 })).toThrow("more adversarial")
    expect(() => validateAuditRunRecord({ ...historyRuns[0]!, at: "not-a-date" })).toThrow("ISO-8601")
    expect(() => validateAuditRunRecord({ ...historyRuns[0]!, extra: true })).toThrow("unknown field")
  })

  test("round-trips through a JSON file", () => {
    const file = join(tempDir(), "nested", "metrics.json")
    const history = new AuditMetricsHistory(createFileHistoryStore(file))
    history.record(historyRuns[0]!)
    history.record(historyRuns[1]!)

    const reread = new AuditMetricsHistory(createFileHistoryStore(file))
    expect(reread.runs()).toEqual([historyRuns[0], historyRuns[1]])
    expect(reread.report().run.id).toBe("r2")
    expect(reread.report().baseline.runs).toBe(1)
  })

  test("a missing file is an empty history", () => {
    expect(createFileHistoryStore(join(tempDir(), "absent.json")).load()).toEqual([])
  })

  test("the default history path lives under .nocowboy and is injectable by root", () => {
    expect(defaultMetricsHistoryPath("/repo")).toBe(join("/repo", ".nocowboy", "audit", "metrics.json"))
    const root = tempDir()
    const history = createDefaultMetricsHistory(root)
    history.record(historyRuns[0]!)
    const file = join(root, ".nocowboy", "audit", "metrics.json")
    expect(existsSync(file)).toBe(true)
    expect(new AuditMetricsHistory(createFileHistoryStore(file)).runs()).toHaveLength(1)
  })

  test("rejects invalid JSON, an unsupported version, and duplicate ids in a file", () => {
    const store = createMemoryHistoryStore()
    expect(store.load()).toEqual([])
    expect(() => parseMetricsHistory("{")).toThrow("invalid metrics history JSON")
    expect(() => parseMetricsHistory('{"version":2,"runs":[]}')).toThrow("unsupported metrics history version")
    expect(() =>
      parseMetricsHistory(JSON.stringify({ version: 1, runs: [historyRuns[0], historyRuns[0]] })),
    ).toThrow("duplicate audit run id")
    expect(parseMetricsHistory(JSON.stringify([historyRuns[0]]))).toEqual([historyRuns[0]!])
    expect(parseMetricsHistory(serializeMetricsHistory([historyRuns[0]!]))).toEqual([historyRuns[0]!])
  })

  test("the file store reports a malformed file instead of silently dropping it", () => {
    const file = join(tempDir(), "metrics.json")
    writeFileSync(file, '{"version":1,"runs":[{"id":""}]}')
    expect(() => createFileHistoryStore(file).load()).toThrow(MetricsHistoryError)
  })
})

describe("audit report with metrics", () => {
  test("runReport appends metrics to the text report", async () => {
    const dir = tempDir()
    const findingsFile = join(dir, "findings.json")
    const metricsFile = join(dir, "metrics.json")
    writeFileSync(findingsFile, JSON.stringify([finding()]))
    writeFileSync(metricsFile, serializeMetricsHistory(historyRuns))
    const sink = capture()
    const code = await runReport({ input: findingsFile, metrics: metricsFile }, sink.io)
    expect(code).toBe(0)
    const text = sink.out.join("\n")
    expect(text).toContain("audit: 1 finding(s)")
    expect(text).toContain("audit metrics: run r4")
    expect(text).toContain("baseline: 3 prior run(s)")
  })

  test("runReport attaches metrics to SARIF without breaking the schema", async () => {
    const dir = tempDir()
    const metricsFile = join(dir, "metrics.json")
    writeFileSync(metricsFile, serializeMetricsHistory(historyRuns))
    const sink = capture()
    const code = await runReport({ json: true, metrics: metricsFile }, sink.io)
    expect(code).toBe(0)
    const sarif = JSON.parse(sink.out[0]!)
    expect(validateSarif(sarif)).toEqual([])
    expect(sarif.runs[0].properties.auditMetrics.run.id).toBe("r4")
    expect(sarif.runs[0].properties.auditMetrics.baseline.runs).toBe(3)
  })

  test("a malformed metrics file fails with a diagnostic", async () => {
    const dir = tempDir()
    const metricsFile = join(dir, "metrics.json")
    writeFileSync(metricsFile, '{"version":1,"runs":[{"id":""}]}')
    const sink = capture()
    const code = await runReport({ metrics: metricsFile }, sink.io)
    expect(code).toBe(1)
    expect(sink.out).toEqual([])
    expect(sink.err.join("\n")).toContain("audit run record requires a non-empty id")
  })
})
