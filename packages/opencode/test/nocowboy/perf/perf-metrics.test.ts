import { describe, expect, test } from "bun:test"
import {
  aggregate,
  compareToBaseline,
  DEFAULT_HEADROOM,
  deriveThreshold,
  deriveThresholds,
  parseProcStatus,
  parsePsRows,
  collectDescendantPids,
  runnerMatches,
  sumTreeRssKb,
  type BaselineFile,
  type TargetMetrics,
} from "../../../../../scripts/perf-metrics"
import {
  formatReadyMarker,
  parseReadyMarkerLine,
  READY_MARKER_ENV,
  readyMarkerEnabled,
} from "../../../src/nocowboy/perf/ready-marker"

describe("aggregate", () => {
  test("reports median and nearest-rank p95", () => {
    const result = aggregate([40, 10, 50, 20, 30])
    expect(result).toEqual({ samples: 5, min: 10, median: 30, p95: 50, max: 50 })
  })

  test("averages the middle pair for an even sample count", () => {
    const result = aggregate(Array.from({ length: 20 }, (_, index) => index + 1))
    expect(result.median).toBe(10.5)
    expect(result.p95).toBe(19)
  })

  test("ignores non-finite samples", () => {
    expect(aggregate([Number.NaN, 5, Number.POSITIVE_INFINITY, 15]).median).toBe(10)
  })

  test("throws instead of reporting a fake zero", () => {
    expect(() => aggregate([])).toThrow()
  })
})

describe("threshold derivation", () => {
  test("latency budget is baseline median plus relative and absolute headroom", () => {
    expect(deriveThreshold("versionMs", 100, DEFAULT_HEADROOM)).toBe(200)
    expect(deriveThreshold("tuiFrameMs", 200, DEFAULT_HEADROOM)).toBe(350)
  })

  test("RSS budget uses its own headroom", () => {
    expect(deriveThreshold("rssMb", 100, DEFAULT_HEADROOM)).toBe(136)
  })

  test("derives a threshold for every metric from the baseline", () => {
    const metrics: TargetMetrics = {
      coldStartMs: { samples: 5, min: 1, median: 100, p95: 100, max: 100 },
      versionMs: { samples: 5, min: 1, median: 100, p95: 100, max: 100 },
      tuiFrameMs: { samples: 5, min: 1, median: 200, p95: 200, max: 200 },
      rssMb: { samples: 5, min: 1, median: 100, p95: 100, max: 100 },
    }
    expect(deriveThresholds(metrics, DEFAULT_HEADROOM)).toEqual({
      coldStartMs: 200,
      versionMs: 200,
      tuiFrameMs: 350,
      rssMb: 136,
    })
  })
})

describe("ready marker", () => {
  test("round-trips through format and parse", () => {
    const line = formatReadyMarker({ t_ms: 123.456, pid: 4242, frame_id: 7 })
    expect(line.startsWith("NOCOWBOY_READY ")).toBe(true)
    expect(parseReadyMarkerLine(line)).toEqual({
      event: "tui.ready",
      t_ms: 123.456,
      pid: 4242,
      frame_id: 7,
    })
  })

  test("finds the marker after unrelated stderr output", () => {
    const parsed = parseReadyMarkerLine(
      'INFO log line\nNOCOWBOY_READY {"event":"tui.ready","t_ms":9,"pid":1,"frame_id":2}',
    )
    expect(parsed?.frame_id).toBe(2)
  })

  test("rejects a loading/legacy handshake and malformed payloads", () => {
    expect(parseReadyMarkerLine("\x1b[?25l framed")).toBeNull()
    expect(parseReadyMarkerLine('NOCOWBOY_READY {"event":"loading","t_ms":1,"pid":1}')).toBeNull()
    expect(parseReadyMarkerLine('NOCOWBOY_READY {"event":"tui.ready","t_ms":-1,"pid":1}')).toBeNull()
    expect(parseReadyMarkerLine('NOCOWBOY_READY {"event":"tui.ready","t_ms":1,"pid":0}')).toBeNull()
    expect(parseReadyMarkerLine("NOCOWBOY_READY not-json")).toBeNull()
  })

  test("is opt-in", () => {
    expect(readyMarkerEnabled({})).toBe(false)
    expect(readyMarkerEnabled({ [READY_MARKER_ENV]: "1" })).toBe(true)
    expect(readyMarkerEnabled({ [READY_MARKER_ENV]: "true" })).toBe(true)
  })
})

describe("process tree RSS", () => {
  const rows = [
    { pid: 1, ppid: 0, rssKb: 100 },
    { pid: 2, ppid: 1, rssKb: 50 },
    { pid: 3, ppid: 2, rssKb: 25 },
    { pid: 4, ppid: 0, rssKb: 999 },
  ]

  test("parses /proc status", () => {
    const text = "Name:\toc\nPPid:\t42\nVmRSS:\t  128 kB\n"
    expect(parseProcStatus(7, text)).toEqual({ pid: 7, ppid: 42, rssKb: 128 })
    expect(parseProcStatus(7, "Name:\toc\n")).toBeNull()
  })

  test("parses ps rows", () => {
    expect(parsePsRows("  10    1  2048\n  11   10  1024\nnot a row\n")).toEqual([
      { pid: 10, ppid: 1, rssKb: 2048 },
      { pid: 11, ppid: 10, rssKb: 1024 },
    ])
  })

  test("collects grandchildren and excludes siblings", () => {
    expect(collectDescendantPids(1, rows).sort()).toEqual([2, 3])
  })

  test("sums the whole subtree, not just the root", () => {
    expect(sumTreeRssKb(1, rows)).toBe(175)
    expect(sumTreeRssKb(99, rows)).toBe(0)
  })

  test("survives a parent cycle without looping forever", () => {
    const cyclic = [
      { pid: 1, ppid: 2, rssKb: 10 },
      { pid: 2, ppid: 1, rssKb: 20 },
    ]
    expect(collectDescendantPids(1, cyclic)).toEqual([2])
  })
})

describe("baseline comparison", () => {
  const metrics: TargetMetrics = {
    coldStartMs: { samples: 5, min: 1, median: 90, p95: 90, max: 90 },
    versionMs: { samples: 5, min: 1, median: 90, p95: 90, max: 90 },
    tuiFrameMs: { samples: 5, min: 1, median: 190, p95: 190, max: 190 },
    rssMb: { samples: 5, min: 1, median: 90, p95: 90, max: 90 },
  }
  const baseline: BaselineFile = {
    schemaVersion: 1,
    measuredAt: "2026-01-01T00:00:00.000Z",
    runner: { platform: "linux", arch: "x64", cpu: "test", bun: "1.3.14" },
    protocol: { runs: 5, warmup: 1, targets: ["source"], readyMarker: "NOCOWBOY_READY" },
    headroom: DEFAULT_HEADROOM,
    targets: { source: { metrics, thresholds: deriveThresholds(metrics, DEFAULT_HEADROOM) } },
  }

  test("passes when the median is under the derived threshold", () => {
    const current = {
      targets: { source: { metrics: { ...metrics, versionMs: { ...metrics.versionMs, median: 184 } } } },
    }
    expect(compareToBaseline(baseline, current)).toEqual([])
  })

  test("fails on a regression above the threshold", () => {
    const current = {
      targets: { source: { metrics: { ...metrics, versionMs: { ...metrics.versionMs, median: 186 } } } },
    }
    expect(compareToBaseline(baseline, current)).toEqual([
      { target: "source", metric: "versionMs", kind: "regression", actual: 186, threshold: 185 },
    ])
  })

  test("fails when the measured target has no baseline entry", () => {
    expect(compareToBaseline(baseline, { targets: { compiled: { metrics } } })).toEqual([
      { target: "compiled", metric: "*", kind: "missing" },
    ])
  })

  test("fails when a metric inside a measured target is missing", () => {
    const incomplete = { ...metrics } as Partial<TargetMetrics>
    delete incomplete.versionMs
    expect(compareToBaseline(baseline, { targets: { source: { metrics: incomplete as TargetMetrics } } })).toEqual([
      { target: "source", metric: "versionMs", kind: "missing" },
    ])
  })

  test("a partial check only evaluates the targets it measured", () => {
    expect(compareToBaseline(baseline, { targets: {} })).toEqual([])
  })

  test("requires the baseline runner to match", () => {
    expect(runnerMatches(baseline, baseline.runner)).toBe(true)
    expect(runnerMatches(baseline, { ...baseline.runner, arch: "arm64" })).toBe(false)
  })
})
