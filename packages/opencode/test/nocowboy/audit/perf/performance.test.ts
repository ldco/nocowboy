import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFinding } from "@/nocowboy/audit/finding"
import { coreRegistry } from "@/nocowboy/audit/registry"
import {
  analyzePerfFiles,
  createPerfBaseline,
  formatPerfBaseline,
  parsePerfBaselineValue,
  PERF_RULES,
  PERF_RULE_IDS,
  renderPerfSection,
  runPerfAudit,
} from "@/nocowboy/audit/perf/index"
import { PERF_METRICS } from "@/nocowboy/audit/perf/types"
import { resolvePerfBudgets } from "@/nocowboy/audit/perf/budgets"

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-perf-"))
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function report(metrics: Record<string, number>, tool = "bench"): string {
  return JSON.stringify({ kind: "nocowboy.perf.report", version: 1, tool, generatedAt: "2026-11-01T10:00:00Z", metrics })
}

function budgets(entries: Array<{ metric: string; max: number; maxRegressionPercent?: number }>): string {
  return JSON.stringify({ kind: "nocowboy.perf.budgets", version: 1, budgets: entries })
}

function baseline(metrics: Record<string, number>): string {
  return JSON.stringify({ kind: "nocowboy.perf.baseline", version: 1, metrics })
}

function row(result: ReturnType<typeof runPerfAudit>, id: string) {
  return result.coverage.entries.find((entry) => entry.id === id)
}

describe("budgets: a breach carries the number and the percentage", () => {
  test("a measured metric above its declared budget is an error with the overage and percent", () => {
    const root = project({
      "perf/report.json": report({ "web.lcp": 3200, "web.inp": 180 }),
      "perf/budgets.json": budgets([
        { metric: "web.lcp", max: 2500 },
        { metric: "web.inp", max: 200 },
      ]),
    })
    const result = runPerfAudit(root)
    const finding = result.findings.find((entry) => entry.ruleId === PERF_RULE_IDS.budgetExceeded)
    expect(finding).toBeDefined()
    expect(finding!.severity).toBe("error")
    expect(finding!.confidence).toBe("confirmed")
    expect(finding!.message).toContain("3200 ms")
    expect(finding!.message).toContain("2500 ms")
    expect(finding!.message).toContain("700 ms")
    expect(finding!.message).toContain("+28.0%")
    expect(finding!.evidence.some((item) => item.startsWith("measured: web.lcp = 3200 ms"))).toBe(true)
    expect(finding!.evidence.some((item) => item.includes("perf/budgets.json (declared)"))).toBe(true)
    expect(finding!.evidence.some((item) => item.includes("over budget: 700 ms (+28.0%)"))).toBe(true)
    // The metric that is inside its budget produces nothing.
    expect(result.findings.filter((entry) => entry.message.includes("web.inp"))).toEqual([])
    const outcome = result.budgets.find((entry) => entry.metric === "web.lcp")
    expect(outcome).toMatchObject({ value: 3200, max: 2500, delta: 700, percent: 28, status: "exceeded" })
  })

  test("the published Core Web Vitals threshold applies when the project declares no budget", () => {
    const root = project({ "perf/report.json": report({ "web.cls": 0.25 }) })
    const result = runPerfAudit(root)
    const finding = result.findings.find((entry) => entry.ruleId === PERF_RULE_IDS.budgetExceeded)
    expect(finding).toBeDefined()
    expect(finding!.message).toContain("0.25")
    expect(finding!.message).toContain("0.1")
    expect(finding!.message).toContain("+150.0%")
    expect(finding!.evidence.some((item) => item.includes("catalog threshold"))).toBe(true)
  })

  test("a metric inside its budget is clean", () => {
    const root = project({
      "perf/report.json": report({ "web.lcp": 2000 }),
      "perf/budgets.json": budgets([{ metric: "web.lcp", max: 2500 }]),
    })
    const result = runPerfAudit(root)
    expect(result.findings).toEqual([])
    expect(result.budgets).toEqual([
      {
        metric: "web.lcp",
        value: 2000,
        unit: "ms",
        max: 2500,
        delta: -500,
        percent: -20,
        status: "pass",
        source: "perf/budgets.json (declared)",
      },
    ])
  })

  test("a zero budget reports the absolute overage and says the percentage is undefined", () => {
    const root = project({
      "perf/report.json": report({ "db.slowQueries": 2 }),
      "perf/budgets.json": budgets([{ metric: "db.slowQueries", max: 0 }]),
    })
    const result = runPerfAudit(root)
    const finding = result.findings.find((entry) => entry.ruleId === PERF_RULE_IDS.budgetExceeded)
    expect(finding).toBeDefined()
    expect(finding!.message).toContain("2")
    expect(finding!.message).toContain("percentage undefined")
    expect(result.budgets[0]).toMatchObject({ delta: 2, percent: null, status: "exceeded" })
  })

  test("a measured metric with no budget is listed, never silently accepted", () => {
    const root = project({ "perf/report.json": report({ "web.bundle.initialKb": 480 }) })
    const result = runPerfAudit(root)
    expect(result.unbudgeted.map((entry) => entry.metric)).toEqual(["web.bundle.initialKb"])
    expect(row(result, "budgets")?.status).toBe("unchecked")
    expect(row(result, "budgets")?.reason).toContain("web.bundle.initialKb")
  })

  test("a max budget on a higher-is-better metric is refused, never read as a ceiling", () => {
    // cache.hitRate = 0.95 against max 0.9 is an improvement. A ceiling would
    // report it as an error/confirmed breach; the declaration is refused by
    // name instead and the metric stays unbudgeted.
    const root = project({
      "perf/report.json": report({ "cache.hitRate": 0.95 }),
      "perf/budgets.json": budgets([{ metric: "cache.hitRate", max: 0.9 }]),
    })
    const result = runPerfAudit(root)
    expect(result.findings).toEqual([])
    expect(result.budgets).toEqual([])
    expect(result.unbudgeted.map((entry) => entry.metric)).toEqual(["cache.hitRate"])
    const failure = result.failures.find((entry) => entry.path === "perf/budgets.json")
    expect(failure?.reason).toContain("higher-is-better")
    expect(failure?.reason).toContain("cache.hitRate")
    expect(row(result, "budgets")?.status).toBe("unchecked")
    expect(row(result, "budgets")?.reason).toContain("cache.hitRate")
  })

  test("the resolver never turns a higher-is-better declaration into a ceiling", () => {
    const resolved = resolvePerfBudgets([
      { path: "perf/budgets.json", budgets: [{ metric: "api.throughput", max: 1000 }] },
    ])
    // The catalog thresholds are still resolved; the higher-is-better
    // declaration is not one of them.
    expect(resolved.some((budget) => budget.metric === "api.throughput")).toBe(false)
    expect(resolved.find((budget) => budget.metric === "web.lcp")?.declared).toBe(false)
  })
})

describe("trend: a regression carries the delta and the percentage", () => {
  test("a metric that grew beyond the baseline tolerance is a regression", () => {
    const root = project({
      "perf/report.json": report({ "api.latency.p95": 420 }),
      "perf/baseline.json": baseline({ "api.latency.p95": 300 }),
      "perf/budgets.json": budgets([{ metric: "api.latency.p95", max: 1000, maxRegressionPercent: 10 }]),
    })
    const result = runPerfAudit(root)
    const finding = result.findings.find((entry) => entry.ruleId === PERF_RULE_IDS.regression)
    expect(finding).toBeDefined()
    expect(finding!.severity).toBe("warning")
    expect(finding!.confidence).toBe("confirmed")
    expect(finding!.message).toContain("420 ms")
    expect(finding!.message).toContain("300 ms")
    expect(finding!.message).toContain("120 ms")
    expect(finding!.message).toContain("+40.0%")
    expect(finding!.message).toContain("10.0% tolerance")
    expect(finding!.evidence.some((item) => item.includes("perf/baseline.json"))).toBe(true)
    expect(result.trend[0]).toMatchObject({ delta: 120, percent: 40, status: "regressed", tolerancePercent: 10 })
  })

  test("a value inside the tolerance is stable", () => {
    const root = project({
      "perf/report.json": report({ "api.latency.p95": 310 }),
      "perf/baseline.json": baseline({ "api.latency.p95": 300 }),
      "perf/budgets.json": budgets([{ metric: "api.latency.p95", max: 1000, maxRegressionPercent: 10 }]),
    })
    const result = runPerfAudit(root)
    expect(result.findings).toEqual([])
    expect(result.trend[0]?.status).toBe("stable")
    expect(row(result, "trend")?.status).toBe("checked")
  })

  test("a higher-is-better metric regresses when it drops", () => {
    const root = project({
      "perf/report.json": report({ "api.throughput": 800 }),
      "perf/baseline.json": baseline({ "api.throughput": 1000 }),
      "perf/budgets.json": budgets([{ metric: "api.throughput", max: 5000, maxRegressionPercent: 10 }]),
    })
    const result = runPerfAudit(root)
    const finding = result.findings.find((entry) => entry.ruleId === PERF_RULE_IDS.regression)
    expect(finding).toBeDefined()
    expect(finding!.message).toContain("below the baseline")
    expect(finding!.message).toContain("-20.0%")
    expect(result.trend[0]?.status).toBe("regressed")
  })

  test("without a baseline the trend row is unchecked, not clean", () => {
    const root = project({ "perf/report.json": report({ "web.lcp": 1000 }) })
    const result = runPerfAudit(root)
    expect(result.trend).toEqual([])
    expect(row(result, "trend")?.status).toBe("unchecked")
    expect(row(result, "trend")?.reason).toContain("nocowboy.perf.baseline")
  })
})

describe("artifacts: only real measurements are used", () => {
  test("a Lighthouse report supplies Core Web Vitals", () => {
    const lighthouse = JSON.stringify({
      lighthouseVersion: "12.2.1",
      audits: {
        "largest-contentful-paint": { numericValue: 1800 },
        "cumulative-layout-shift": { numericValue: 0.04 },
        "total-blocking-time": { numericValue: 120 },
        "server-response-time": { numericValue: 300 },
        "interaction-to-next-paint": { numericValue: null },
      },
    })
    const root = project({ "reports/lighthouse-home.json": lighthouse })
    const result = runPerfAudit(root)
    const measured = new Map(result.measurements.map((entry) => [entry.metric, entry.value]))
    expect(measured.get("web.lcp")).toBe(1800)
    expect(measured.get("web.cls")).toBe(0.04)
    expect(measured.get("web.tbt")).toBe(120)
    expect(measured.get("web.ttfb")).toBe(300)
    // A null audit is "not applicable", not zero.
    expect(measured.has("web.inp")).toBe(false)
    expect(row(result, "frontend.cwv")?.status).toBe("unchecked")
    expect(row(result, "frontend.cwv")?.reason).toContain("missing web.inp")
    expect(result.artifacts[0]).toMatchObject({ path: "reports/lighthouse-home.json", kind: "lighthouse", tool: "lighthouse" })
  })

  test("a k6 summary supplies percentiles, throughput and the error rate", () => {
    const k6 = JSON.stringify({
      metrics: {
        http_req_duration: { values: { "p(50)": 35, "p(95)": 210, "p(99)": 780, avg: 90 } },
        http_reqs: { values: { rate: 1250 } },
        http_req_failed: { values: { rate: 0.004 } },
      },
    })
    const root = project({ "bench/k6-summary.json": k6 })
    const result = runPerfAudit(root)
    const measured = new Map(result.measurements.map((entry) => [entry.metric, entry.value]))
    expect(measured.get("api.latency.p50")).toBe(35)
    expect(measured.get("api.latency.p95")).toBe(210)
    expect(measured.get("api.latency.p99")).toBe(780)
    expect(measured.get("api.throughput")).toBe(1250)
    expect(measured.get("api.errorRate")).toBe(0.004)
    expect(row(result, "api.latency")?.status).toBe("checked")
  })

  test("autocannon publishes p50 and p99 only: p95 stays unmeasured instead of invented", () => {
    const autocannon = JSON.stringify({
      connections: 50,
      duration: 10,
      latency: { p50: 12, p99: 260 },
      requests: { average: 4200, total: 42000 },
      errors: 0,
      non2xx: 420,
    })
    const root = project({ "bench/autocannon.json": autocannon })
    const result = runPerfAudit(root)
    const metrics = result.measurements.map((entry) => entry.metric)
    expect(metrics).toContain("api.latency.p50")
    expect(metrics).toContain("api.latency.p99")
    expect(metrics).not.toContain("api.latency.p95")
    expect(result.measurements.find((entry) => entry.metric === "api.errorRate")?.value).toBeCloseTo(0.01, 5)
    expect(row(result, "api.latency")?.status).toBe("unchecked")
    expect(row(result, "api.latency")?.reason).toContain("missing api.latency.p95")
  })

  test("one metric measured by two artifacts is dropped as ambiguous, not averaged", () => {
    const root = project({
      "perf/report.json": report({ "web.lcp": 2500 }),
      "reports/lighthouse-home.json": JSON.stringify({
        lighthouseVersion: "12.2.1",
        audits: { "largest-contentful-paint": { numericValue: 4000 } },
      }),
    })
    const result = runPerfAudit(root)
    expect(result.measurements.map((entry) => entry.metric)).not.toContain("web.lcp")
    expect(
      result.failures.some((failure) => failure.reason.includes('metric "web.lcp" is measured by more than one artifact')),
    ).toBe(true)
    expect(row(result, "frontend.cwv")?.status).toBe("unchecked")
  })

  test("a malformed artifact at the documented path is a failure its metrics do not hide", () => {
    const root = project({ "perf/report.json": "{ not json" })
    const result = runPerfAudit(root)
    expect(result.findings).toEqual([])
    expect(result.failures[0]?.path).toBe("perf/report.json")
    expect(result.failures[0]?.reason).toContain("invalid JSON")
    expect(row(result, "frontend.cwv")?.status).toBe("unchecked")
  })

  test("a JSON outside the artifact locations is not read as an artifact", () => {
    // The audit writes its own JSON sidecars into the tree; reading every JSON
    // would make the second run see the first report and change its answer.
    const result = runPerfAudit(project({ "out/report.json": report({ "web.lcp": 3200 }), "package.json": "{}" }))
    expect(result.measurements).toEqual([])
    expect(result.artifacts).toEqual([])
    expect(result.coverage.files).toBe(0)
  })

  test("an unknown metric id and an out-of-range ratio are rejected loudly", () => {
    const unknown = runPerfAudit(project({ "perf/report.json": report({ "web.nope": 1 }) }))
    expect(unknown.failures[0]?.reason).toContain('unknown performance metric "web.nope"')

    const range = runPerfAudit(project({ "perf/report.json": report({ "web.cls": 12 }) }))
    expect(range.failures[0]?.reason).toContain("must be between 0 and 1")
  })

  test("a budget declared twice inside one artifact is a named failure and the first value wins", () => {
    // The later duplicate used to be accepted silently, so a bogus 100 replaced
    // a declared 2500 and a fast page was reported as a breach.
    const root = project({
      "perf/report.json": report({ "web.lcp": 900 }),
      "perf/budgets.json": budgets([
        { metric: "web.lcp", max: 2500 },
        { metric: "web.lcp", max: 100 },
      ]),
    })
    const result = runPerfAudit(root)
    expect(result.findings).toEqual([])
    expect(result.budgets).toEqual([expect.objectContaining({ metric: "web.lcp", max: 2500, status: "pass" })])
    const failure = result.failures.find((entry) => entry.reason.includes('budget for "web.lcp" is declared more than once'))
    expect(failure).toBeDefined()
    expect(failure?.path).toBe("perf/budgets.json")
    expect(failure?.reason).toContain("the later declaration was not used")
  })

  test("two baseline artifacts are a named failure and the trend is not computed", () => {
    // Picking one baseline would invent which "before" is the truth; the trend
    // is refused and the row names the ambiguity instead of a missing file.
    const root = project({
      "perf/report.json": report({ "web.lcp": 1200 }),
      "perf/baseline.json": baseline({ "web.lcp": 1000 }),
      "perf/baseline-old.json": baseline({ "web.lcp": 3000 }),
    })
    const result = runPerfAudit(root)
    expect(result.trend).toEqual([])
    expect(result.findings).toEqual([])
    const failure = result.failures.find((entry) => entry.reason.includes("more than one baseline artifact"))
    expect(failure).toBeDefined()
    expect(failure?.reason).toContain("perf/baseline.json")
    expect(failure?.reason).toContain("perf/baseline-old.json")
    expect(row(result, "trend")?.status).toBe("unchecked")
    expect(row(result, "trend")?.reason).toContain("more than one baseline")
  })

  test("the artifact catalog is the only source of unit and direction", () => {
    expect(PERF_METRICS.get("web.lcp")).toMatchObject({ unit: "ms", direction: "lower", defaultMax: 2500 })
    expect(PERF_METRICS.get("api.throughput")).toMatchObject({ unit: "per-second", direction: "higher" })
    expect(PERF_METRICS.get("cache.hitRate")).toMatchObject({ direction: "higher" })
  })
})

describe("database statistics: slow queries, scans and locks name the row", () => {
  test("a database artifact produces per-query and per-table findings with evidence", () => {
    const db = JSON.stringify({
      kind: "nocowboy.perf.db",
      version: 1,
      database: "postgres",
      slowQueryThresholdMs: 100,
      slowQueries: [
        { query: "SELECT * FROM orders WHERE customer_id = $1", meanTimeMs: 420, calls: 1200, rows: 900000 },
      ],
      tables: [
        { name: "orders", seqScans: 8300, sizeMb: 1200, locks: 4 },
        { name: "small_lookup", seqScans: 12 },
      ],
    })
    const root = project({ "perf/db.json": db })
    const result = runPerfAudit(root)
    const slow = result.findings.find((entry) => entry.ruleId === PERF_RULE_IDS.slowQuery)
    expect(slow).toBeDefined()
    expect(slow!.message).toContain("420 ms")
    expect(slow!.evidence.some((item) => item.includes("SELECT * FROM orders"))).toBe(true)
    expect(slow!.evidence.some((item) => item.includes("100 ms (exporter threshold)"))).toBe(true)

    const scans = result.findings.filter((entry) => entry.ruleId === PERF_RULE_IDS.sequentialScan)
    expect(scans).toHaveLength(2)
    const orders = scans.find((entry) => entry.message.includes('"orders"'))
    expect(orders).toBeDefined()
    expect(orders!.message).toContain("8300")

    const lock = result.findings.find((entry) => entry.ruleId === PERF_RULE_IDS.tableLock)
    expect(lock?.message).toContain("4 lock wait(s)")

    const measured = new Map(result.measurements.map((entry) => [entry.metric, entry.value]))
    expect(measured.get("db.slowQueries")).toBe(1)
    expect(measured.get("db.seqScans")).toBe(8312)
    expect(measured.get("db.locks")).toBe(4)
    expect(measured.get("db.largestTableMb")).toBe(1200)
  })

  test("a section the exporter did not report stays unmeasured", () => {
    const db = JSON.stringify({
      kind: "nocowboy.perf.db",
      version: 1,
      tables: [{ name: "events", sizeMb: 900 }],
    })
    const result = runPerfAudit(project({ "perf/db.json": db }))
    const metrics = result.measurements.map((entry) => entry.metric)
    expect(metrics).toContain("db.largestTableMb")
    expect(metrics).not.toContain("db.slowQueries")
    expect(row(result, "db.slow-queries")?.status).toBe("unchecked")
  })
})

describe("static checks on markup and stylesheets", () => {
  const html = [
    "<!doctype html>",
    "<html>",
    "<head>",
    '<script src="/app.js"></script>',
    "</head>",
    "<body>",
    '<img src="/hero.png">',
    '<img src="/logo.png" width="64" height="64">',
    "</body>",
    "</html>",
    "",
  ].join("\n")

  test("an image without intrinsic dimensions is a layout-shift risk", () => {
    const result = runPerfAudit(project({ "public/index.html": html }))
    const findings = result.findings.filter((entry) => entry.ruleId === PERF_RULE_IDS.imgWithoutDimensions)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.line).toBe(7)
    expect(findings[0]!.message).toContain("width/height")
    expect(findings[0]!.confidence).toBe("hypothesis")
    expect(findings[0]!.path).toBe("public/index.html")
  })

  test("a render-blocking head script is flagged, a deferred or module one is not", () => {
    const result = runPerfAudit(project({ "public/index.html": html }))
    const blocking = result.findings.filter((entry) => entry.ruleId === PERF_RULE_IDS.renderBlockingScript)
    expect(blocking).toHaveLength(1)
    expect(blocking[0]!.line).toBe(4)

    const clean = [
      "<html>",
      "<head>",
      '<script defer src="/a.js"></script>',
      '<script type="module" src="/b.js"></script>',
      "</head>",
      '<body><img src="/x.png" width="10" height="10"></body>',
      "</html>",
    ].join("\n")
    expect(runPerfAudit(project({ "index.html": clean })).findings).toEqual([])
  })

  test("an @font-face without font-display is flagged, one with it is not", () => {
    const bad = '@font-face {\n  font-family: "Inter";\n  src: url("/inter.woff2");\n}\n'
    const finding = runPerfAudit(project({ "src/app.css": bad })).findings.find(
      (entry) => entry.ruleId === PERF_RULE_IDS.fontDisplayMissing,
    )
    expect(finding).toBeDefined()
    expect(finding!.line).toBe(1)
    expect(finding!.message).toContain('"Inter"')
    expect(finding!.language).toBe("css")

    const good = '@font-face {\n  font-family: "Inter";\n  src: url("/inter.woff2");\n  font-display: swap;\n}\n'
    expect(runPerfAudit(project({ "src/app.css": good })).findings).toEqual([])
  })

  test("the assets row is empty when there is no markup or stylesheet", () => {
    const result = runPerfAudit(project({ "perf/report.json": report({ "web.lcp": 1000 }) }))
    expect(row(result, "frontend.assets")?.status).toBe("empty")
  })
})

describe("reuse: N+1 and missing indexes are the database domain's findings", () => {
  function dbFinding(ruleId: string, symbol: string) {
    return createFinding({
      language: "typescript",
      ruleId,
      ruleVersion: "1.0.0",
      severity: "warning",
      confidence: "hypothesis",
      detector: "deterministic",
      path: "src/repo.ts",
      line: 10,
      symbol,
      evidence: [`src/repo.ts:10 — ${symbol}`],
      repro: "read src/repo.ts",
      message: `${ruleId} on ${symbol}`,
    })
  }

  test("without database findings the rows are unchecked", () => {
    const result = runPerfAudit(project({ "perf/report.json": report({ "api.latency.p95": 100 }) }))
    expect(row(result, "api.n-plus-one")?.status).toBe("unchecked")
    expect(row(result, "db.indexes")?.status).toBe("unchecked")
  })

  test("supplied findings make the rows checked and appear only as reuse", () => {
    const result = runPerfAudit(project({ "perf/report.json": report({ "api.latency.p95": 100 }) }), {
      related: [
        dbFinding("db/n-plus-one", "listUsers"),
        dbFinding("db/missing-index", "orders"),
        dbFinding("security/csrf", "x"),
      ],
    })
    expect(row(result, "api.n-plus-one")).toMatchObject({ status: "checked", findings: 1 })
    // A checked row carries no `reason`; the shared contract reserves it for
    // unchecked/manual rows, and the reuse is named in `result.reused`.
    expect(row(result, "api.n-plus-one")?.reason).toBeUndefined()
    expect(row(result, "db.indexes")).toMatchObject({ status: "checked", findings: 1 })
    expect(result.reused.map((entry) => entry.ruleId)).toEqual(["db/n-plus-one", "db/missing-index"])
    // The same defect is not re-reported under a second rule id.
    expect(result.findings.some((finding) => finding.ruleId.startsWith("db/"))).toBe(false)
  })
})

describe("coverage and report", () => {
  test("a fully measured project inside budget with an unchanged baseline is clean", () => {
    const metrics = { "web.lcp": 2000, "web.inp": 120, "web.cls": 0.05 }
    const root = project({
      "perf/report.json": report(metrics),
      "perf/baseline.json": baseline(metrics),
    })
    const result = runPerfAudit(root)
    expect(result.findings).toEqual([])
    expect(result.failures).toEqual([])
    expect(row(result, "frontend.cwv")).toMatchObject({ status: "checked", findings: 0 })
    expect(row(result, "trend")).toMatchObject({ status: "checked", findings: 0 })
    expect(result.budgets.every((outcome) => outcome.status === "pass")).toBe(true)
    expect(result.trend.every((outcome) => outcome.status === "stable")).toBe(true)
    expect(result.blocking).toEqual([])
  })

  test("a repository with no artifact keeps every measurement row unchecked", () => {
    const result = runPerfAudit(project({ "src/index.ts": "export const value = 1\n" }))
    expect(result.findings).toEqual([])
    const measurementRows = result.coverage.entries.filter((entry) => entry.id !== "frontend.assets")
    expect(measurementRows.every((entry) => entry.status !== "checked")).toBe(true)
    expect(result.measurements).toEqual([])
    expect(result.artifacts).toEqual([])
  })

  test("detected render and build tooling without an artifact is named unchecked", () => {
    const root = project({
      "next.config.mjs": "export default {}\n",
      "vite.config.ts": "export default {}\n",
    })
    const result = runPerfAudit(root)
    expect(result.coverage.unsupported.map((entry) => entry.id)).toEqual(["render-mode", "build-stats"])
    expect(result.coverage.unsupported[0]?.examples).toEqual(["next.config.mjs"])
  })

  test("the performance section states budgets, trend, coverage, failures and attestation", () => {
    const root = project({
      "perf/report.json": report({ "web.lcp": 3200 }),
      "perf/budgets.json": budgets([{ metric: "web.lcp", max: 2500 }]),
      "perf/baseline.json": baseline({ "web.lcp": 2000 }),
      "perf/db.json": JSON.stringify({ kind: "nocowboy.perf.db", version: 1 }),
    })
    const section = renderPerfSection(runPerfAudit(root)).join("\n")
    expect(section.startsWith("## Performance")).toBe(true)
    expect(section).toContain("budgets:")
    expect(section).toContain("web.lcp = 3200 ms | budget 2500 ms | 700 ms (+28.0%) | exceeded")
    expect(section).toContain("trend (vs baseline):")
    expect(section).toContain("+60.0%")
    expect(section).toContain("coverage:")
    expect(section).toContain("artifact failures")
    expect(section).toContain("attestation required")
    expect(section).toContain("blocking: none")
    expect(section).toContain("findings (")
  })

  test("every performance rule is registered in the core registry", () => {
    const registry = coreRegistry()
    expect(PERF_RULES.length).toBe(8)
    for (const rule of PERF_RULES) {
      expect({
        language: rule.language,
        id: rule.id,
        registered: registry.get(rule.language, rule.id) !== undefined,
      }).toEqual({ language: rule.language, id: rule.id, registered: true })
    }
  })

  test("a baseline round-trips through the artifact contract", () => {
    const measurements = analyzePerfFiles([
      { path: "perf/report.json", source: report({ "web.lcp": 2000, "api.throughput": 1500 }) },
    ]).measurements
    const artifact = createPerfBaseline(measurements, "2026-11-01T10:00:00Z")
    expect(artifact.metrics).toEqual({ "web.lcp": 2000, "api.throughput": 1500 })
    expect(parsePerfBaselineValue(JSON.parse(formatPerfBaseline(artifact)), "perf/baseline.json")).toEqual({
      "web.lcp": 2000,
      "api.throughput": 1500,
    })
    expect(formatPerfBaseline(artifact).endsWith("\n")).toBe(true)
  })
})
