// Publishable project-audit report.
//
// These tests pin the item's acceptance criteria: an executive summary with a
// risk score derived from the run, every domain and unchecked scope visible,
// deterministic JSON and SARIF sidecars, and an honest previous-run comparison.
// The honesty rules are asserted as invariants, not as prose: a domain that did
// not run cannot claim a finding, and the word "clean" never describes it.

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFinding, type AuditFinding } from "../../../src/nocowboy/audit/finding"
import {
  MARKET_DOMAINS,
  MARKET_DOMAIN_TITLES,
  buildDomainLedger,
  buildMarketSummary,
  buildRiskScore,
  readPreviousRun,
  renderCoverageMap,
  renderExecutiveSummary,
  renderFindingsDetail,
  renderMcpHygiene,
  renderPreviousRun,
  renderProfiles,
  renderRiskScore,
  riskScoreFromPoints,
  type MarketBuildInput,
  type MarketDomainInput,
  type MarketMcpReport,
  type MarketPreviousRun,
} from "../../../src/nocowboy/audit/market-report"
import { listAuditSourceFiles } from "../../../src/nocowboy/audit/capability"
import { isAuditArtifactPath } from "../../../src/nocowboy/audit/artifacts"
import { analyzeArtifactProfiles } from "../../../src/nocowboy/audit/rules/architecture"
import { buildAuditReport } from "../../../src/nocowboy/audit/release-report"
import type { AuditWorkflowResult } from "../../../src/nocowboy/audit/workflow"
import { listStackPaths } from "../../../src/nocowboy/audit/stacks/detect"
import { validateSarif } from "./sarif-validator"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "market-report-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(join(root, "docs", "roadmap.json"), JSON.stringify({ versions: [], features: [] }))
  return root
}

function finding(overrides: Partial<AuditFinding> = {}): AuditFinding {
  return createFinding({
    language: "typescript",
    ruleId: "quality-ratchet/as-any",
    ruleVersion: "1.0.0",
    severity: "warning",
    confidence: "confirmed",
    detector: "deterministic",
    path: "src/a.ts",
    line: 3,
    symbol: "value",
    evidence: ["`as any`"],
    repro: "bun scripts/quality-ratchet.ts",
    message: "`as any` hides a type error",
    ...overrides,
  })
}

function cleanDomains(): MarketDomainInput[] {
  return MARKET_DOMAINS.map((id) => ({ id, section: MARKET_DOMAIN_TITLES[id], files: 1, findings: 0, confirmed: 0 }))
}

function uncheckedDomain(id: (typeof MARKET_DOMAINS)[number], reason: string): MarketDomainInput {
  return { id, files: null, findings: 0, confirmed: 0, reason }
}

function emptyMcp(): MarketMcpReport {
  return { configs: [], skipped: [], servers: [], findings: [], tools: null }
}

function summaryInput(overrides: Partial<MarketBuildInput> = {}): MarketBuildInput {
  const confirmed = overrides.confirmed ?? []
  const hypothesis = overrides.hypothesis ?? []
  return {
    version: "9.9.9",
    date: "2026-11-07",
    layer: "project-audit",
    agentRan: false,
    scanFindings: confirmed.length + hypothesis.length,
    confirmed,
    hypothesis,
    domainFindings: 0,
    filesInScope: 12,
    domains: buildDomainLedger(cleanDomains()),
    profiles: [],
    stacks: [],
    mcp: emptyMcp(),
    uncheckedZones: 0,
    uncheckedRequirements: 0,
    unverifiedConfirmed: 0,
    knownFindingIds: new Set<string>(),
    cost: { filesInScope: 12, agentCells: 0, agentCostUsd: 0, cacheHits: 0 },
    ...overrides,
  }
}

describe("coverage map", () => {
  test("lists every required domain in reading order", () => {
    const rows = buildDomainLedger(cleanDomains())
    expect(rows.map((row) => row.id)).toEqual([...MARKET_DOMAINS])
    expect(rows.every((row) => row.status === "checked")).toBe(true)
    for (const id of MARKET_DOMAINS) expect(rows.some((row) => row.id === id)).toBe(true)
  })

  test("a domain that did not run is unchecked with its reason and carries no findings", () => {
    const inputs = cleanDomains().map((input) =>
      input.id === "db" ? uncheckedDomain("db", "the database adapter threw") : input,
    )
    const row = buildDomainLedger(inputs).find((entry) => entry.id === "db")
    expect(row?.status).toBe("unchecked")
    expect(row?.section).toBeNull()
    expect(row?.reason).toBe("the database adapter threw")
    expect(row?.findings).toBe(0)
  })

  test("refuses a missing domain: the report may not hide one", () => {
    const inputs = cleanDomains().filter((input) => input.id !== "perf")
    expect(() => buildDomainLedger(inputs)).toThrow(/missing domain\(s\): perf/)
  })

  test("refuses a duplicated domain", () => {
    const inputs = cleanDomains()
    inputs.push({ id: "api", section: "api", files: 1, findings: 0, confirmed: 0 })
    expect(() => buildDomainLedger(inputs)).toThrow(/listed twice/)
  })

  test("refuses findings claimed by a domain that did not run", () => {
    const inputs = cleanDomains().map((input) =>
      input.id === "security"
        ? { id: "security" as const, files: null, findings: 2, confirmed: 1, reason: "not run" }
        : input,
    )
    expect(() => buildDomainLedger(inputs)).toThrow(/cannot carry findings/)
  })

  test("refuses an unchecked domain that does not say why", () => {
    const inputs = cleanDomains().map((input) =>
      input.id === "legal" ? { id: "legal" as const, files: null, findings: 0, confirmed: 0 } : input,
    )
    expect(() => buildDomainLedger(inputs)).toThrow(/must name why/)
  })

  test("renders unchecked domains as unchecked, never as clean", () => {
    const inputs = cleanDomains().map((input) =>
      input.id === "ui-ux" ? uncheckedDomain("ui-ux", "the UI scan did not run") : input,
    )
    const summary = buildMarketSummary(summaryInput({ domains: buildDomainLedger(inputs) }))
    const text = renderCoverageMap(summary).join("\n")
    const row = text.split("\n").find((line) => line.startsWith("| `ui-ux`"))
    expect(row).toBeDefined()
    expect(row).toContain("unchecked")
    expect(row).toContain("the UI scan did not run")
    expect(row).not.toContain("clean")
    expect(summary.counts.domainsChecked).toBe(MARKET_DOMAINS.length - 1)
    expect(summary.counts.domainsUnchecked).toBe(1)
  })
})

describe("risk score", () => {
  test("is zero for a run that covered every domain and found nothing", () => {
    const risk = buildRiskScore({
      confirmed: [],
      hypothesis: [],
      domains: buildDomainLedger(cleanDomains()),
      uncheckedZones: 0,
      unverifiedConfirmed: 0,
    })
    expect(risk.score).toBe(0)
    expect(risk.band).toBe("low")
    expect(risk.points).toBe(0)
  })

  test("weighs severity in order and hypotheses below confirmations", () => {
    const points = (severity: AuditFinding["severity"], confidence: AuditFinding["confidence"]) =>
      buildRiskScore({
        confirmed: confidence === "confirmed" ? [finding({ severity, confidence })] : [],
        hypothesis: confidence === "hypothesis" ? [finding({ severity, confidence })] : [],
        domains: buildDomainLedger(cleanDomains()),
        uncheckedZones: 0,
        unverifiedConfirmed: 0,
      }).points
    expect(points("critical", "confirmed")).toBeGreaterThan(points("error", "confirmed"))
    expect(points("error", "confirmed")).toBeGreaterThan(points("warning", "confirmed"))
    expect(points("warning", "confirmed")).toBeGreaterThan(points("info", "confirmed"))
    expect(points("error", "hypothesis")).toBeLessThan(points("error", "confirmed"))
  })

  test("an unchecked domain costs more than a clean one and can move the band", () => {
    const clean = buildMarketSummary(summaryInput())
    const unchecked = buildMarketSummary(
      summaryInput({
        domains: buildDomainLedger(
          cleanDomains().map((input) =>
            input.id === "security" ? uncheckedDomain("security", "the security scan did not run") : input,
          ),
        ),
      }),
    )
    expect(unchecked.risk.points).toBe(clean.risk.points + 4)
    expect(unchecked.risk.score).toBeGreaterThan(clean.risk.score)
  })

  test("unchecked zones and unverified confirmations are drivers with counts", () => {
    const risk = buildRiskScore({
      confirmed: [finding({ severity: "error" })],
      hypothesis: [],
      domains: buildDomainLedger(cleanDomains()),
      uncheckedZones: 3,
      unverifiedConfirmed: 1,
    })
    const byId = new Map(risk.components.map((component) => [component.id, component]))
    expect(byId.get("zones")?.count).toBe(3)
    expect(byId.get("zones")?.points).toBe(3)
    expect(byId.get("unverified")?.count).toBe(1)
    expect(risk.points).toBe(6 + 3 + 1)
  })

  test("the saturating score is monotone and bounded by 100", () => {
    expect(riskScoreFromPoints(0)).toBe(0)
    expect(riskScoreFromPoints(10)).toBeLessThan(riskScoreFromPoints(100))
    expect(riskScoreFromPoints(100_000)).toBeLessThanOrEqual(100)
    expect(riskScoreFromPoints(100_000)).toBeGreaterThan(riskScoreFromPoints(1_000))
  })

  test("the same input always produces the same score", () => {
    const input = summaryInput({ confirmed: [finding({ severity: "error" }), finding({ path: "src/b.ts" })] })
    expect(buildMarketSummary(input).risk).toEqual(buildMarketSummary(input).risk)
  })
})

describe("summary counts", () => {
  test("counts agree with the input", () => {
    const confirmed = [finding(), finding({ path: "src/b.ts" })]
    const hypothesis = [finding({ confidence: "hypothesis", severity: "info", path: "src/h.ts" })]
    const summary = buildMarketSummary(
      summaryInput({
        confirmed,
        hypothesis,
        knownFindingIds: new Set([confirmed[0]?.id ?? ""]),
        cost: { filesInScope: 12, agentCells: 4, agentCostUsd: 0.25, cacheHits: 1 },
      }),
    )
    expect(summary.counts.confirmed).toBe(2)
    expect(summary.counts.hypothesis).toBe(1)
    expect(summary.counts.totalFindings).toBe(3)
    expect(summary.findingTrend).toEqual({ new: 2, known: 1 })
    expect(summary.counts.domainsChecked).toBe(MARKET_DOMAINS.length)
    expect(summary.cost.agentCostUsd).toBe(0.25)
  })

  test("counts are derived from the run, not from constants", () => {
    const small = buildMarketSummary(summaryInput())
    const large = buildMarketSummary(
      summaryInput({
        confirmed: [finding({ severity: "critical" }), finding({ path: "src/b.ts", severity: "error" })],
        uncheckedZones: 2,
      }),
    )
    expect(large.counts.totalFindings).not.toBe(small.counts.totalFindings)
    expect(large.risk.score).not.toBe(small.risk.score)
    expect(large.risk.components).not.toEqual(small.risk.components)
  })
})

describe("executive summary", () => {
  test("states the verdict, the score and the same numbers as the summary", () => {
    const input = summaryInput({ confirmed: [finding({ severity: "error" })] })
    const summary = buildMarketSummary(input)
    const text = renderExecutiveSummary({ summary, confirmed: input.confirmed, hypothesis: input.hypothesis, trend: {} }).join("\n")
    expect(text).toContain("## Executive summary")
    expect(text).toContain(`Verdict: ${summary.risk.band.toUpperCase()} risk (${summary.risk.score}/100)`)
    expect(text).toContain(`${summary.counts.confirmed} confirmed and ${summary.counts.hypothesis} hypothesis`)
    expect(text).toContain(`**${summary.counts.domainsChecked}/${summary.domains.length}** checked`)
    expect(text).toContain("**not run**")
  })

  test("never upgrades an unchecked scope to a pass", () => {
    const domains = buildDomainLedger(
      cleanDomains().map((input) =>
        input.id === "db" ? uncheckedDomain("db", "the database adapter threw") : input,
      ),
    )
    const summary = buildMarketSummary(summaryInput({ domains }))
    const text = renderExecutiveSummary({ summary, confirmed: [], hypothesis: [], trend: {} }).join("\n")
    expect(text).toContain("**1** unchecked")
    expect(text).toContain("A domain marked `unchecked` did not run")
    expect(text).not.toContain("no issues")
  })

  test("risk section shows every driver and the method", () => {
    const summary = buildMarketSummary(summaryInput({ confirmed: [finding({ severity: "critical" })] }))
    const text = renderRiskScore(summary).join("\n")
    expect(text).toContain("## Risk score")
    expect(text).toContain(`**${summary.risk.score}/100**`)
    for (const component of summary.risk.components) {
      expect(text).toContain(component.label)
      expect(text).toContain(String(component.points))
    }
    expect(text).toContain("score = round(100")
  })
})

describe("RISE per profile", () => {
  test("a detected scaffold is unchecked with its reason", () => {
    const analysis = analyzeArtifactProfiles([
      { path: "packages/sdk/package.json", source: JSON.stringify({ name: "sdk", exports: "./index.js" }) },
    ])
    const library = analysis.profiles.find((profile) => profile.id === "library")
    expect(library?.status).toBe("unchecked")
    expect(library?.reason).toContain("scaffold")
    expect(library?.title).toContain("Library")

    const summary = buildMarketSummary(summaryInput({ profiles: analysis.profiles }))
    const text = renderProfiles(summary, []).join("\n")
    expect(text).toContain("## RISE per profile")
    expect(text).toContain("`library`")
    expect(text).toContain("scaffold")
  })

  test("an undetected profile is empty and the section says profiles are unchecked, not passed", () => {
    const summary = buildMarketSummary(summaryInput({ profiles: [] }))
    const text = renderProfiles(summary, []).join("\n")
    expect(text).toContain("unchecked")
    expect(text).toContain("not passed")
    expect(summary.counts.profilesChecked).toBe(0)
  })

  test("a failed profile pass is named, never rendered as 'no profile detected'", () => {
    const summary = buildMarketSummary(summaryInput({ profiles: [], profileFailure: "tree walk failed" }))
    const text = renderProfiles(summary, []).join("\n")
    expect(text).toContain("The artifact-profile pass did not run")
    expect(text).toContain("tree walk failed")
    expect(summary.profileFailure).toBe("tree walk failed")
  })
})

describe("MCP hygiene", () => {
  test("no declaration is unchecked, not clean", () => {
    const text = renderMcpHygiene(emptyMcp()).join("\n")
    expect(text).toContain("## MCP hygiene")
    expect(text).toContain("none found")
    expect(text).toContain("`unchecked` here, not clean")
  })

  test("declared servers and findings are listed with their reason", () => {
    const mcp: MarketMcpReport = {
      configs: ["nocowboy.json"],
      skipped: [],
      servers: [
        { name: "nutausik", source: "nocowboy.json", enabled: true, transport: "local", status: "retired", reason: "server is retired" },
      ],
      findings: [{ source: "nocowboy.json", server: "nutausik", kind: "retired", severity: "warning", reason: "server is retired" }],
      tools: { id: "mcp", title: "Service and MCP", status: "checked", files: 2, findings: 1, checks: 2, ranChecks: 2, reason: null },
    }
    const text = renderMcpHygiene(mcp).join("\n")
    expect(text).toContain("Config surfaces audited: **1**")
    expect(text).toContain("`nutausik`")
    expect(text).toContain("retired")
    expect(text).toContain("Tool-level checks (RISE MCP profile): **checked**")
  })

  test("a declaration audit that could not run is named", () => {
    const text = renderMcpHygiene({ ...emptyMcp(), failure: "config discovery failed" }).join("\n")
    expect(text).toContain("did not run")
    expect(text).toContain("config discovery failed")
    expect(text).toContain("unchecked")
  })
})

describe("findings detail", () => {
  test("every finding carries evidence, repro, cost attribution and trend", () => {
    const confirmed = [finding({ evidence: ["`as any`", "src/a.ts:3"], repro: "bun scripts/quality-ratchet.ts" })]
    const hypothesis = [finding({ id: "h1", confidence: "hypothesis", severity: "info", path: "src/h.ts" })]
    const text = renderFindingsDetail(
      confirmed,
      hypothesis,
      { [confirmed[0]?.id ?? ""]: "known" },
      { filesInScope: 3, agentCells: 0, agentCostUsd: 0, cacheHits: 0 },
    ).join("\n")
    expect(text).toContain("## Findings with evidence, repro and trend")
    expect(text).toContain("evidence: `as any`")
    expect(text).toContain("repro: `bun scripts/quality-ratchet.ts`")
    expect(text).toContain("deterministic rule scan — 0 model calls")
    expect(text).toContain("trend: known")
    expect(text).toContain("trend: new")
  })

  test("a semantic finding is attributed to the run's spend, never a per-call guess", () => {
    const semantic = finding({ detector: "semantic", confidence: "hypothesis" })
    const text = renderFindingsDetail(
      [],
      [semantic],
      {},
      { filesInScope: 1, agentCells: 7, agentCostUsd: 0.42, cacheHits: 0 },
      { model: "m" },
    ).join("\n")
    expect(text).toContain("agent pass (model `m`) — attributed to 7 cell(s), $0.4200 run spend")
  })

  test("past the cap the remainder is counted, not dropped silently", () => {
    const many = Array.from({ length: 45 }, (_, index) => finding({ path: `src/${index}.ts` }))
    const text = renderFindingsDetail(
      many,
      [],
      {},
      { filesInScope: 45, agentCells: 0, agentCostUsd: 0, cacheHits: 0 },
      { maxFindings: 2 },
    ).join("\n")
    expect(text).toContain("### Confirmed (45)")
    expect(text).toContain("43 more finding(s) are listed in the JSON sidecar")
  })
})

describe("previous run", () => {
  test("no previous run is stated, never rendered as an improvement", () => {
    const summary = buildMarketSummary(summaryInput())
    const text = renderPreviousRun(summary).join("\n")
    expect(text).toContain("No earlier project-audit sidecar")
    expect(text).toContain("unchecked")
    expect(text).not.toContain("improved.")
  })

  test("regressions and domain status changes are named", () => {
    const previous: MarketPreviousRun = {
      date: "2026-10-01",
      path: "docs/audit/2026-10-01-project-audit.json",
      findings: 1,
      confirmed: 1,
      hypothesis: 0,
      uncheckedZones: 0,
      uncheckedDomains: 0,
      riskScore: 10,
      riskBand: "low",
      domainStatus: [{ id: "db", status: "unchecked" }],
    }
    const summary = buildMarketSummary(
      summaryInput({
        confirmed: [finding({ severity: "error" }), finding({ path: "src/b.ts", severity: "error" })],
        previous,
      }),
    )
    const text = renderPreviousRun(summary).join("\n")
    expect(text).toContain("## Previous run comparison")
    expect(text).toContain("+1 worse")
    expect(text).toContain("2026-10-01")
    expect(text).toContain("`db`: unchecked → checked")
  })

  test("a drop in findings is reported as better, with the totals-only note for old artifacts", () => {
    const previous: MarketPreviousRun = {
      date: "2026-10-01",
      path: "docs/audit/2026-10-01-project-audit.json",
      findings: 5,
      confirmed: 5,
      hypothesis: 0,
      uncheckedZones: 2,
      uncheckedDomains: 0,
      riskScore: 40,
      riskBand: "elevated",
      domainStatus: [],
    }
    const summary = buildMarketSummary(summaryInput({ confirmed: [finding()], previous }))
    const text = renderPreviousRun(summary).join("\n")
    expect(text).toContain("-4 better")
    expect(text).toContain("only the totals are compared")
  })

  test("an unreadable previous sidecar is named, and the trend stays unchecked", () => {
    const previous: MarketPreviousRun = {
      date: "2026-10-01",
      path: "docs/audit/2026-10-01-project-audit.json",
      findings: null,
      confirmed: null,
      hypothesis: null,
      uncheckedZones: null,
      uncheckedDomains: null,
      riskScore: null,
      riskBand: null,
      domainStatus: [],
      error: "Unexpected token < in JSON",
    }
    const summary = buildMarketSummary(summaryInput({ previous }))
    const text = renderPreviousRun(summary).join("\n")
    expect(text).toContain("could not be read")
    expect(text).toContain("Unexpected token <")
    expect(text).toContain("unchecked, not")
  })

  test("reads the latest earlier sidecar and never the same date", () => {
    const root = fixture()
    const dir = join(root, "docs", "audit")
    mkdirSync(dir, { recursive: true })
    const previous = {
      variant: "full",
      layer: "project-audit",
      date: "2026-10-01",
      confirmed: [finding()],
      hypothesis: [],
      unchecked: [{ subsystem: "ui", language: "typescript", reason: "not run" }],
      findings: 1,
      market: {
        risk: { score: 23, band: "moderate" },
        counts: { totalFindings: 1, confirmed: 1, hypothesis: 0, uncheckedZones: 1, domainsUnchecked: 2 },
        domains: [{ id: "api", status: "unchecked" }],
      },
    }
    writeFileSync(join(dir, "2026-10-01-project-audit.json"), JSON.stringify(previous))
    writeFileSync(
      join(dir, "2026-10-15-project-audit.json"),
      JSON.stringify({
        ...previous,
        date: "2026-10-15",
        findings: 4,
        market: { ...previous.market, risk: { score: 99, band: "critical" } },
      }),
    )
    const read = readPreviousRun(root, "2026-10-15")
    expect(read?.date).toBe("2026-10-01")
    expect(read?.findings).toBe(1)
    expect(read?.riskScore).toBe(23)
    expect(read?.uncheckedDomains).toBe(2)
    expect(read?.domainStatus).toEqual([{ id: "api", status: "unchecked" }])

    expect(readPreviousRun(root, "2026-10-01")).toBeUndefined()
    expect(readPreviousRun(root, "2026-09-01")).toBeUndefined()
    expect(readPreviousRun(join(root, "docs", "missing"), "2026-10-15")).toBeUndefined()
  })

  test("falls back to the legacy combined sidecar and ignores the completion artifact", () => {
    const root = fixture()
    const dir = join(root, "docs", "audit")
    mkdirSync(dir, { recursive: true })
    const legacy = {
      variant: "full",
      layer: "project-audit",
      date: "2026-10-05",
      confirmed: [finding()],
      hypothesis: [],
      unchecked: [],
      findings: 1,
    }
    writeFileSync(join(dir, "2026-10-05-audit.json"), JSON.stringify(legacy))
    writeFileSync(join(dir, "2026-10-20-completion-audit.json"), JSON.stringify({ ...legacy, date: "2026-10-20" }))
    const read = readPreviousRun(root, "2026-11-07")
    expect(read?.date).toBe("2026-10-05")
    expect(read?.path).toBe("docs/audit/2026-10-05-audit.json")
    expect(read?.findings).toBe(1)
    expect(read?.riskScore).toBeNull()
  })

  test("prefers the project-audit sidecar over the legacy name on the same date", () => {
    const root = fixture()
    const dir = join(root, "docs", "audit")
    mkdirSync(dir, { recursive: true })
    const base = { variant: "full", layer: "project-audit", confirmed: [], hypothesis: [], unchecked: [], findings: 2 }
    writeFileSync(join(dir, "2026-10-05-audit.json"), JSON.stringify({ ...base, date: "2026-10-05", findings: 9 }))
    writeFileSync(join(dir, "2026-10-05-project-audit.json"), JSON.stringify({ ...base, date: "2026-10-05", findings: 2 }))
    const read = readPreviousRun(root, "2026-11-07")
    expect(read?.path).toBe("docs/audit/2026-10-05-project-audit.json")
    expect(read?.findings).toBe(2)
  })

  test("a corrupt sidecar is returned with its error instead of throwing", () => {
    const root = fixture()
    const dir = join(root, "docs", "audit")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "2026-10-01-project-audit.json"), "{ not json")
    const read = readPreviousRun(root, "2026-11-07")
    expect(read?.error).toBeDefined()
    expect(read?.findings).toBeNull()
  })
})

describe("report artifacts are never audit input", () => {
  function artifactRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "audit-artifacts-"))
    roots.push(root)
    mkdirSync(join(root, "docs", "audit"), { recursive: true })
    mkdirSync(join(root, "src"), { recursive: true })
    writeFileSync(join(root, "src", "index.ts"), "export const value = 1\n")
    writeFileSync(
      join(root, "docs", "audit", "2026-11-10-project-audit.md"),
      "# NoCowboy 9.9.9 — project audit report\n\nbody\n",
    )
    writeFileSync(
      join(root, "docs", "audit", "2026-11-10-project-audit.json"),
      JSON.stringify({ variant: "full", layer: "project-audit", date: "2026-11-10", confirmed: [] }),
    )
    writeFileSync(
      join(root, "docs", "audit", "2026-11-10-project-audit.sarif.json"),
      JSON.stringify({
        version: "2.1.0",
        runs: [{ tool: { driver: { name: "NoCowboy Audit" } }, results: [], properties: { audit: "project" } }],
      }),
    )
    writeFileSync(join(root, "docs", "guide.md"), "# Guide\n\nA normal document.\n")
    writeFileSync(join(root, "docs", "config.json"), JSON.stringify({ name: "a-normal-config" }))
    return root
  }

  test("both repository walkers skip a recognized artifact", () => {
    const root = artifactRoot()
    const artifactMarkdown = "docs/audit/2026-11-10-project-audit.md"
    const artifactJson = "docs/audit/2026-11-10-project-audit.json"
    const artifactSarif = "docs/audit/2026-11-10-project-audit.sarif.json"

    expect(isAuditArtifactPath(root, artifactMarkdown)).toBe(true)
    expect(isAuditArtifactPath(root, artifactJson)).toBe(true)
    expect(isAuditArtifactPath(root, artifactSarif)).toBe(true)
    expect(isAuditArtifactPath(root, "docs/guide.md")).toBe(false)
    expect(isAuditArtifactPath(root, "docs/config.json")).toBe(false)

    const stackPaths = listStackPaths(root)
    expect(stackPaths).not.toContain(artifactMarkdown)
    expect(stackPaths).not.toContain(artifactJson)
    expect(stackPaths).not.toContain(artifactSarif)
    expect(stackPaths).toContain("docs/guide.md")
    expect(stackPaths).toContain("docs/config.json")
    expect(stackPaths).toContain("src/index.ts")

    const sourceFiles = listAuditSourceFiles(root)
    expect(sourceFiles).not.toContain(artifactMarkdown)
    expect(sourceFiles).not.toContain(artifactJson)
    expect(sourceFiles).not.toContain(artifactSarif)
    expect(sourceFiles).toContain("src/index.ts")
  })

  test("the detection path list does not change when the artifact is removed", () => {
    const root = artifactRoot()
    const withArtifacts = listStackPaths(root).filter((path) => !path.startsWith("docs/audit/"))
    rmSync(join(root, "docs", "audit"), { recursive: true, force: true })
    const withoutArtifacts = listStackPaths(root)
    expect(withArtifacts).toEqual(withoutArtifacts)
  })
})


// integration: the artifact a human reads
function workflow(findings: readonly AuditFinding[], withDomains: boolean): AuditWorkflowResult {
  const confirmed = findings.filter((entry) => entry.confidence === "confirmed")
  const hypothesis = findings.filter((entry) => entry.confidence !== "confirmed")
  return {
    mode: "full",
    root: ".",
    findings: [...findings],
    groups: [],
    coverage: { languages: [], unknownLanguages: [], findings: findings.length },
    withRules: ["typescript"],
    withoutRules: [],
    targets: ["src/a.ts"],
    changed: [],
    graph: {
      findings: findings.length,
      stats: { files: 1, structuredFiles: 1, findings: findings.length, selfReexports: 0, durationMs: 1 },
      selfReexports: { statements: 0, files: [] },
    },
    precision: { ok: true, cases: 1, false: 0, downgraded: [] },
    sections: { confirmed: [...confirmed], hypothesis: [...hypothesis], unchecked: [] },
    stacks: {
      findings: [],
      detection: { stacks: [], unsupported: [], packages: 0 },
      coverage: [],
      rules: [],
      prompts: [],
    },
    uncoveredChanged: [],
    incomplete: false,
    exitCode: 0,
    ratchet: {
      ok: true,
      exitCode: 0,
      comparison: { newFindings: [], legacyFindings: [...findings], fixed: [], unseen: [], outOfScope: [], ok: true },
      blockers: [],
      belowThreshold: [],
      hypothesis: [],
      counts: { baseline: findings.length, current: findings.length, new: 0, legacy: findings.length, fixed: 0 },
    },
    ...(withDomains
      ? {
          security: {
            categories: [],
            findings: findings.length,
            confirmed: confirmed.length,
            unchecked: [],
            manual: [],
            blocking: [],
          },
          codeQuality: { categories: [], findings: findings.length, confirmed: confirmed.length, unchecked: [] },
        }
      : {}),
  } as AuditWorkflowResult
}

function reportDeps(findings: readonly AuditFinding[], withDomains = true) {
  return {
    runWorkflow: async () => workflow(findings, withDomains),
    precision: async () => ({
      cases: 1,
      cleanCases: 1,
      defectCases: 0,
      findings: 1,
      confirmed: 0,
      false: 1,
      ok: true,
      downgraded: [],
      rules: [],
    }),
    gitText: (args: readonly string[]) => (args[0] === "rev-parse" ? "abc123def456" : undefined),
    now: new Date("2026-11-07T00:00:00Z"),
  }
}

describe("project audit artifact", () => {
  test("carries the executive summary, risk score, coverage map, profiles, MCP and trend", async () => {
    const root = fixture()
    const report = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding({ severity: "error" }), finding({ id: "h2", confidence: "hypothesis", path: "src/c.ts" })]),
    )
    for (const section of [
      "## Executive summary",
      "## Risk score",
      "## Coverage map",
      "## Previous run comparison",
      "## RISE per profile",
      "## MCP hygiene",
      "## Findings with evidence, repro and trend",
      "## Run summary",
      "## Cost and latency",
      "## Reproduction",
    ]) {
      expect(report.markdown).toContain(section)
    }
    expect(report.market).toBeDefined()
    expect(report.markdown).toContain(`Verdict: ${report.market?.risk.band.toUpperCase()} risk`)
    expect(report.markdown).toContain("No earlier project-audit sidecar")
  })

  test("a domain whose section did not run is unchecked in the artifact, with a reason", async () => {
    const root = fixture()
    const report = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding()], false),
    )
    const security = report.market?.domains.find((row) => row.id === "security")
    expect(security?.status).toBe("unchecked")
    expect(security?.reason).toBe("the domain section did not run in this audit variant")
    expect(report.markdown).toContain("the domain section did not run in this audit variant")
    expect(report.market?.counts.domainsUnchecked).toBeGreaterThanOrEqual(1)
  })

  test("the JSON sidecar is the report object: same risk, same domains, same counts", async () => {
    const root = fixture()
    const report = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding({ severity: "critical" })]),
    )
    const json = JSON.parse(readFileSync(report.sidecars?.json ?? "", "utf-8"))
    expect(json.market.risk.score).toBe(report.market?.risk.score)
    expect(json.market.counts.totalFindings).toBe(report.market?.counts.totalFindings)
    expect(json.market.domains.map((row: { id: string }) => row.id)).toEqual(report.market?.domains.map((row) => row.id))
    expect(json.findings).toBe(report.market?.counts.totalFindings)
  })

  test("the SARIF sidecar is valid and its results match the reported findings", async () => {
    const root = fixture()
    const report = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding(), finding({ id: "h3", confidence: "hypothesis", path: "src/d.ts" })]),
    )
    const sarif = JSON.parse(readFileSync(report.sidecars?.sarif ?? "", "utf-8"))
    expect(validateSarif(sarif)).toEqual([])
    expect(sarif.runs[0].results).toHaveLength(2)
    expect(sarif.runs[0].tool.driver.version).toBe("9.9.9")
  })

  test("two identical runs produce byte-identical markdown, JSON and SARIF", async () => {
    const root = fixture()
    const first = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding()]),
    )
    const second = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding()]),
    )
    expect(second.markdown).toBe(first.markdown)
    expect(readFileSync(second.sidecars?.json ?? "", "utf-8")).toBe(readFileSync(first.sidecars?.json ?? "", "utf-8"))
    expect(readFileSync(second.sidecars?.sarif ?? "", "utf-8")).toBe(readFileSync(first.sidecars?.sarif ?? "", "utf-8"))
    expect(second.market?.counts).toEqual(first.market?.counts)
  })

  test("the completion artifact stays scan-only: no market layer, no risk score", async () => {
    const root = fixture()
    const report = await buildAuditReport(
      { root, variant: "completion", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding()]),
    )
    expect(report.market).toBeUndefined()
    expect(report.markdown).toContain("completion audit report")
    expect(report.markdown).not.toContain("## Executive summary")
  })
})

describe("honest labels", () => {
  test("a scan-only artifact never claims an agent pass in its header", async () => {
    const root = fixture()
    const report = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding()]),
    )
    expect(report.markdown).toContain("project-audit — scan only (no agent pass)")
    expect(report.markdown).not.toContain("project-audit — agent audit + scan")
  })

  test("the run summary and the coverage map report the same unchecked-domain count", async () => {
    const root = fixture()
    const report = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding()], false),
    )
    const summary = report.market
    expect(summary).toBeDefined()
    expect(report.markdown).toContain(
      `Unchecked domains: **${summary?.counts.domainsUnchecked}** of ${summary?.domains.length}`,
    )
    expect(report.markdown).toContain(`**${summary?.counts.domainsUnchecked}** unchecked (each named in the coverage map)`)
  })

  test("the coverage map cites section headings the document actually carries", async () => {
    const root = fixture()
    const report = await buildAuditReport(
      { root, variant: "full", version: "9.9.9", date: "2026-11-07" },
      reportDeps([finding()]),
    )
    for (const id of ["api", "db"]) {
      const row = report.market?.domains.find((entry) => entry.id === id)
      expect(row?.status).toBe("checked")
      const heading = row?.section ?? ""
      expect(heading.length).toBeGreaterThan(0)
      expect(report.markdown).toContain(`## ${heading}`)
      expect(report.markdown).toContain(`\`## ${heading}\``)
    }
  })

  test("a monorepo's packs are distinguishable by package root", () => {
    const pack = (packageRoot: string) => ({
      id: "bun",
      title: "Bun",
      language: "typescript",
      frameworks: ["bun"],
      priority: "P0" as const,
      packageRoot,
      status: "checked" as const,
      files: 2,
      findings: 0,
      rules: [],
      ranRules: [],
      ruleHits: [],
      evidence: [],
    })
    const summary = buildMarketSummary(summaryInput({ stacks: [pack("packages/a"), pack("packages/b")] }))
    const text = renderCoverageMap(summary).join("\n")
    expect(text).toContain("| pack | package |")
    expect(text).toContain("\`packages/a\`")
    expect(text).toContain("\`packages/b\`")
    expect(summary.stacks.map((row) => row.packageRoot)).toEqual(["packages/a", "packages/b"])
  })
})
