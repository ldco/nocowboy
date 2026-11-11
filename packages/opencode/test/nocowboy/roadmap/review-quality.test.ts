// Review quality guard: sampling rules, the durable per-run record, the
// cross-model adversarial gate, precision/escaped reporting and the automatic
// backlog ticket. Everything runs against a throwaway repository root, so a
// restart is proven by re-reading the JSONL file, not by keeping state alive.

import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DEFAULT_PRECISION_THRESHOLD,
  DEFAULT_SAMPLE_EVERY,
  HIGH_RISK_DOMAINS,
  highRiskDomains,
  loadReviewQuality,
  openReviewQualityTicket,
  recordAdversarialReview,
  recordEscapedDefect,
  recordReviewVerdict,
  renderReviewQuality,
  resolveReviewQualitySettings,
  reviewQualityPath,
  safeRunId,
  samplingDecision,
  summarizeReviewQuality,
  type ReviewQualitySettings,
} from "../../../src/nocowboy/roadmap/review-quality"
import { createFileMetricsSink, runMetricsCli } from "../../../src/nocowboy/roadmap/metrics"

const roots: string[] = []
const T0 = Date.parse("2026-11-08T10:00:00.000Z")

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tmpRoot(features: Array<{ id: string; version?: string }> = []): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-review-quality-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(
    join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [], features: features.map((feature) => ({ status: "merged", ...feature })) }, null, 2) + "\n",
  )
  return root
}

const SETTINGS: ReviewQualitySettings = { sampleEvery: 5, precisionThreshold: 0.8 }
const MODELS = { reviewerModel: "vendor-b/model-b", authorModel: "vendor-a/model-a" }

function accept(root: string, run: string, item: string, required: string[] = [], settings = SETTINGS) {
  return recordReviewVerdict({
    root,
    run,
    item,
    verdict: "APPROVED",
    ...MODELS,
    reviewedTree: `tree-${item}`,
    requiredChecks: required,
    settings,
    at: T0,
  })
}

function reject(root: string, run: string, item: string) {
  return recordReviewVerdict({
    root,
    run,
    item,
    verdict: "REJECTED",
    ...MODELS,
    reviewedTree: `tree-${item}`,
    requiredChecks: [],
    settings: SETTINGS,
    at: T0,
  })
}

function different(item: string, verdict: "APPROVED" | "REJECTED", findings: string[] = []) {
  return { root: "", run: "run-a", item, reviewerModel: "vendor-c/model-c", verdict, findings, at: T0 }
}

describe("high-risk domains", () => {
  it("marks security, data, infra and deps, and maps architect_signoff to api", () => {
    expect(HIGH_RISK_DOMAINS).toEqual(["security", "data", "api", "infra", "deps"])
    expect(highRiskDomains([{ id: "security" }, { id: "data" }, { id: "infra" }, { id: "deps" }])).toEqual([
      "security",
      "data",
      "infra",
      "deps",
    ])
    expect(highRiskDomains([{ id: "architect_signoff" }])).toEqual(["api"])
    expect(highRiskDomains([{ id: "deps" }, { id: "architect_signoff" }])).toEqual(["deps", "api"])
  })

  it("does not treat ui as high risk", () => {
    expect(highRiskDomains([{ id: "ui" }])).toEqual([])
    expect(highRiskDomains([])).toEqual([])
  })
})

describe("sampling rule", () => {
  it("samples every Nth approval", () => {
    const picked = [0, 1, 2, 3, 4].map((acceptedBefore) =>
      samplingDecision({ acceptedBefore, highRisk: [], everyN: 3 }).sampled,
    )
    expect(picked).toEqual([false, false, true, false, false])
    expect(samplingDecision({ acceptedBefore: 5, highRisk: [], everyN: 3 })).toEqual({
      sampled: true,
      reasons: ["every-n"],
    })
  })

  it("always samples a high-risk approval, even off the Nth boundary", () => {
    expect(samplingDecision({ acceptedBefore: 0, highRisk: ["security"], everyN: 5 })).toEqual({
      sampled: true,
      reasons: ["high-risk"],
    })
    expect(samplingDecision({ acceptedBefore: 4, highRisk: ["api"], everyN: 5 })).toEqual({
      sampled: true,
      reasons: ["high-risk", "every-n"],
    })
  })

  it("samples every approval when N is 1 and never samples without high risk when N is 0", () => {
    expect(samplingDecision({ acceptedBefore: 7, highRisk: [], everyN: 1 }).sampled).toBe(true)
    expect(samplingDecision({ acceptedBefore: 7, highRisk: [], everyN: 0 }).sampled).toBe(false)
  })
})

describe("settings", () => {
  it("defaults, reads the environment, and lets config win", () => {
    expect(resolveReviewQualitySettings({ env: {} })).toEqual({
      sampleEvery: DEFAULT_SAMPLE_EVERY,
      precisionThreshold: DEFAULT_PRECISION_THRESHOLD,
    })
    expect(
      resolveReviewQualitySettings({
        env: { NOCOWBOY_REVIEW_SAMPLE_EVERY: "3", NOCOWBOY_REVIEW_PRECISION_THRESHOLD: "0.9" },
      }),
    ).toEqual({ sampleEvery: 3, precisionThreshold: 0.9 })
    expect(
      resolveReviewQualitySettings({
        sample_every: 7,
        precision_threshold: 0.95,
        env: { NOCOWBOY_REVIEW_SAMPLE_EVERY: "3", NOCOWBOY_REVIEW_PRECISION_THRESHOLD: "0.9" },
      }),
    ).toEqual({ sampleEvery: 7, precisionThreshold: 0.95 })
  })

  it("ignores invalid environment values instead of crashing a run", () => {
    expect(
      resolveReviewQualitySettings({
        env: { NOCOWBOY_REVIEW_SAMPLE_EVERY: "0", NOCOWBOY_REVIEW_PRECISION_THRESHOLD: "5" },
      }),
    ).toEqual({ sampleEvery: DEFAULT_SAMPLE_EVERY, precisionThreshold: DEFAULT_PRECISION_THRESHOLD })
  })
})

describe("durable verdict record", () => {
  it("records approvals, samples every Nth and keeps the log readable after a restart", () => {
    const root = tmpRoot()
    for (const [index, item] of ["a", "b", "c", "d", "e"].entries()) {
      const recorded = accept(root, "run-a", item)
      expect(recorded.ok).toBe(true)
      if (!recorded.ok) continue
      expect(recorded.acceptedIndex).toBe(index + 1)
      expect(recorded.sample.sampled).toBe(index === 4)
    }
    const loaded = loadReviewQuality(root, "run-a")
    expect(loaded.invalid).toBe(0)
    expect(loaded.events).toHaveLength(5)
    expect(loaded.events.map((event) => event.kind)).toEqual(["verdict", "verdict", "verdict", "verdict", "verdict"])
  })

  it("always samples a high-risk item and records why", () => {
    const root = tmpRoot()
    const recorded = accept(root, "run-a", "auth-change", ["security"])
    expect(recorded.ok).toBe(true)
    if (!recorded.ok) return
    expect(recorded.sample).toEqual({ sampled: true, reasons: ["high-risk"] })
    expect(recorded.event.high_risk).toEqual(["security"])
    expect(recorded.event.required_checks).toEqual(["security"])
  })

  it("records a rejection but never samples it", () => {
    const root = tmpRoot()
    const recorded = reject(root, "run-a", "bad")
    expect(recorded.ok).toBe(true)
    if (!recorded.ok) return
    expect(recorded.event.verdict).toBe("REJECTED")
    expect(recorded.sample).toEqual({ sampled: false, reasons: [] })
    expect(summarizeReviewQuality({ run: "run-a", events: loadReviewQuality(root, "run-a").events }).accepted).toBe(0)
  })

  it("drops an approval from the accepted set when a later verdict rejects it", () => {
    const root = tmpRoot()
    accept(root, "run-a", "a", ["security"])
    reject(root, "run-a", "a")
    const summary = summarizeReviewQuality({ run: "run-a", events: loadReviewQuality(root, "run-a").events })
    expect(summary.accepted).toBe(0)
    expect(summary.sampled).toBe(0)
    // The fix cycle starts a fresh approval, which is sampled again because it
    // is a high-risk item.
    const again = accept(root, "run-a", "a", ["security"])
    expect(again.ok && again.sample.sampled).toBe(true)
  })

  it("does not re-sample an item that was already approved in this run", () => {
    const root = tmpRoot()
    const first = accept(root, "run-a", "a")
    const second = accept(root, "run-a", "a")
    expect(first.ok && first.sample.sampled).toBe(false)
    expect(second.ok && second.sample.sampled).toBe(false)
    expect(second.ok && second.acceptedIndex).toBe(1)
  })

  it("refuses a self-review at the run record level", () => {
    const root = tmpRoot()
    const refused = recordReviewVerdict({
      root,
      run: "run-a",
      item: "a",
      verdict: "APPROVED",
      reviewerModel: "same/model",
      authorModel: "same/model",
      reviewedTree: "tree",
      requiredChecks: [],
      settings: SETTINGS,
      at: T0,
    })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain("self-review")
  })

  it("refuses an unsafe run id and an item without models", () => {
    const root = tmpRoot()
    expect(safeRunId("../escape")).toBeUndefined()
    expect(safeRunId("run-a")).toBe("run-a")
    expect(accept(root, "../escape", "a").ok).toBe(false)
    expect(
      recordReviewVerdict({
        root,
        run: "run-a",
        item: "a",
        verdict: "APPROVED",
        reviewerModel: "",
        authorModel: "vendor-a/model-a",
        reviewedTree: "tree",
        requiredChecks: [],
        settings: SETTINGS,
        at: T0,
      }).ok,
    ).toBe(false)
  })

  it("counts a corrupt log line instead of guessing at it", () => {
    const root = tmpRoot()
    accept(root, "run-a", "a")
    const file = reviewQualityPath(root, "run-a")
    writeFileSync(file, `${readFileSync(file, "utf-8")}{not json}\n`)
    const loaded = loadReviewQuality(root, "run-a")
    expect(loaded.events).toHaveLength(1)
    expect(loaded.invalid).toBe(1)
  })
})

describe("adversarial re-review gate", () => {
  it("refuses a re-review on the first reviewer's model or the author's model", () => {
    const root = tmpRoot()
    accept(root, "run-a", "a", ["security"])
    const same = recordAdversarialReview({
      root,
      run: "run-a",
      item: "a",
      reviewerModel: "vendor-b/model-b",
      verdict: "APPROVED",
      findings: [],
    })
    expect(same.ok).toBe(false)
    if (!same.ok) expect(same.error).toContain("DIFFERENT model")
    const author = recordAdversarialReview({
      root,
      run: "run-a",
      item: "a",
      reviewerModel: "vendor-a/model-a",
      verdict: "APPROVED",
      findings: [],
    })
    expect(author.ok).toBe(false)
  })

  it("refuses an item that was not sampled and one that was never accepted", () => {
    const root = tmpRoot()
    accept(root, "run-a", "a")
    const notSampled = recordAdversarialReview({
      root,
      run: "run-a",
      item: "a",
      reviewerModel: "vendor-c/model-c",
      verdict: "APPROVED",
      findings: [],
    })
    expect(notSampled.ok).toBe(false)
    if (!notSampled.ok) expect(notSampled.error).toContain("not sampled")
    const unknown = recordAdversarialReview({
      root,
      run: "run-a",
      item: "ghost",
      reviewerModel: "vendor-c/model-c",
      verdict: "APPROVED",
      findings: [],
    })
    expect(unknown.ok).toBe(false)
  })

  it("requires findings for a REJECTED verdict and refuses findings on APPROVED", () => {
    const root = tmpRoot()
    accept(root, "run-a", "a", ["security"])
    const empty = recordAdversarialReview({ ...different("a", "REJECTED"), root })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error).toContain("must name the confirmed finding")
    const contradictory = recordAdversarialReview({ ...different("a", "APPROVED", ["a finding"]), root })
    expect(contradictory.ok).toBe(false)
  })

  it("records a confirmed defect from a different model", () => {
    const root = tmpRoot()
    accept(root, "run-a", "a", ["security"])
    const recorded = recordAdversarialReview({
      ...different("a", "REJECTED", ["the token is logged"]),
      root,
    })
    expect(recorded.ok).toBe(true)
    if (!recorded.ok) return
    expect(recorded.event.reviewer_model).toBe("vendor-c/model-c")
    expect(recorded.event.first_reviewer_model).toBe("vendor-b/model-b")
    expect(loadReviewQuality(root, "run-a").events.at(-1)?.kind).toBe("adversarial")
  })
})

describe("escaped defects", () => {
  it("records a defect completion-audit found in an accepted item, once", () => {
    const root = tmpRoot([{ id: "a", version: "v1.26.5" }])
    accept(root, "run-a", "a", ["security"])
    const first = recordEscapedDefect({ root, run: "run-a", item: "a", source: "audit", finding: "FAIL a", at: T0 })
    expect(first.ok && first.duplicate).toBe(false)
    const again = recordEscapedDefect({ root, run: "run-a", item: "a", source: "audit", finding: "FAIL a", at: T0 })
    expect(again.ok && again.duplicate).toBe(true)
    const events = loadReviewQuality(root, "run-a").events
    expect(events.filter((event) => event.kind === "escaped")).toHaveLength(1)
  })

  it("refuses an item this run did not accept", () => {
    const root = tmpRoot()
    reject(root, "run-a", "bad")
    expect(recordEscapedDefect({ root, run: "run-a", item: "bad", source: "audit", finding: "FAIL" }).ok).toBe(false)
    expect(recordEscapedDefect({ root, run: "run-a", item: "ghost", source: "audit", finding: "FAIL" }).ok).toBe(false)
    expect(recordEscapedDefect({ root, run: "run-a", item: "bad", source: "audit", finding: "" }).ok).toBe(false)
  })
})

describe("precision and escaped share", () => {
  it("measures precision over re-reviewed approvals and the escaped share over accepted items", () => {
    const root = tmpRoot([{ id: "a", version: "v1.26.5" }])
    accept(root, "run-a", "a", ["security"])
    accept(root, "run-a", "b")
    accept(root, "run-a", "c")
    recordAdversarialReview({ ...different("a", "REJECTED", ["leaks a token", "no rollback"]), root })
    recordEscapedDefect({ root, run: "run-a", item: "a", source: "audit", finding: "FAIL a" })

    const loaded = loadReviewQuality(root, "run-a")
    const summary = summarizeReviewQuality({ run: "run-a", events: loaded.events, invalid: loaded.invalid })
    expect(summary.approved).toBe(3)
    expect(summary.accepted).toBe(3)
    expect(summary.sampled).toBe(1)
    expect(summary.reReviewed).toBe(1)
    expect(summary.confirmed).toBe(1)
    expect(summary.confirmedFindings).toBe(2)
    expect(summary.precision).toBe(0)
    expect(summary.belowThreshold).toBe(true)
    expect(summary.escaped).toBe(1)
    expect(summary.escapedShare).toBeCloseTo(1 / 3, 10)
    expect(summary.threshold).toBe(0.8)
  })

  it("reports a pending sample without claiming a precision", () => {
    const root = tmpRoot()
    accept(root, "run-a", "a", ["deps"])
    const summary = summarizeReviewQuality({ run: "run-a", events: loadReviewQuality(root, "run-a").events })
    expect(summary.sampled).toBe(1)
    expect(summary.reReviewed).toBe(0)
    expect(summary.pending).toBe(1)
    expect(summary.precision).toBeNull()
    expect(summary.belowThreshold).toBe(false)
    const text = renderReviewQuality(summary)
    expect(text).toContain("precision —")
    expect(text).toContain("pending 1")
  })

  it("prints precision, sample and escaped share in the run report", () => {
    const root = tmpRoot()
    const run = "run-report"
    const sink = createFileMetricsSink({ root, run, now: () => T0 })
    sink.record({ item: "a", phase: "claimed", state: "done", at: T0 })
    accept(root, run, "a", ["security"], SETTINGS)
    recordAdversarialReview({
      root,
      run,
      item: "a",
      reviewerModel: "vendor-c/model-c",
      verdict: "APPROVED",
      findings: [],
      at: T0,
    })
    const out: string[] = []
    const code = runMetricsCli({ root, run, io: { out: (text) => out.push(text), err: () => {} } })
    expect(code).toBe(0)
    const text = out.join("")
    expect(text).toContain("review quality: precision 100.0%")
    expect(text).toContain("sample 1/1")
    expect(text).toContain("escaped 0/1")

    const json: string[] = []
    expect(runMetricsCli({ root, run, json: true, io: { out: (text) => json.push(text), err: () => {} } })).toBe(0)
    const parsed = JSON.parse(json.join("")) as { review_quality: { precision: number | null; sampled: number } }
    expect(parsed.review_quality.precision).toBe(1)
    expect(parsed.review_quality.sampled).toBe(1)
  })
})

describe("automatic ticket below threshold", () => {
  function lowQuality(root: string, run = "run-low") {
    accept(root, run, "a", ["security"])
    recordAdversarialReview({
      root,
      run,
      item: "a",
      reviewerModel: "vendor-c/model-c",
      verdict: "REJECTED",
      findings: ["the auth check is skipped"],
      at: T0,
    })
    const loaded = loadReviewQuality(root, run)
    return summarizeReviewQuality({ run, events: loaded.events })
  }

  it("writes a durable backlog ticket once, in the item's release", () => {
    const root = tmpRoot([{ id: "a", version: "v1.27.0" }])
    const summary = lowQuality(root)
    expect(summary.belowThreshold).toBe(true)
    const ticket = openReviewQualityTicket({ root, summary })
    expect(ticket.opened).toBe(true)
    expect(ticket.path).toBe("docs/backlog/1.27.0/review-quality-guard-run-low.md")
    const body = readFileSync(join(root, ticket.path!), "utf-8")
    expect(body).toContain("Review quality below threshold")
    expect(body).toContain("Precision ревьюера 0.0% ниже порога")
    expect(body).toContain("**Version при импорте:** v1.27.0")
    expect(body).toContain("auth check is skipped")

    const again = openReviewQualityTicket({ root, summary })
    expect(again).toMatchObject({ opened: false, already: true })
  })

  it("opens nothing when precision is at or above threshold", () => {
    const root = tmpRoot([{ id: "a", version: "v1.27.0" }])
    accept(root, "run-ok", "a", ["security"])
    recordAdversarialReview({
      root,
      run: "run-ok",
      item: "a",
      reviewerModel: "vendor-c/model-c",
      verdict: "APPROVED",
      findings: [],
      at: T0,
    })
    const summary = summarizeReviewQuality({ run: "run-ok", events: loadReviewQuality(root, "run-ok").events })
    expect(summary.belowThreshold).toBe(false)
    expect(openReviewQualityTicket({ root, summary })).toEqual({ opened: false })
    expect(existsSync(join(root, "docs", "backlog"))).toBe(false)
  })

  it("honours an explicit release and refuses when no release can be derived", () => {
    const root = tmpRoot()
    const summary = lowQuality(root)
    const explicit = openReviewQualityTicket({ root, summary, release: "2.0.0" })
    expect(explicit.path).toBe("docs/backlog/2.0.0/review-quality-guard-run-low.md")
    const bare = tmpRoot()
    const bareSummary = lowQuality(bare, "run-bare")
    const refused = openReviewQualityTicket({ root: bare, summary: bareSummary })
    expect(refused.opened).toBe(false)
    if (!refused.error) throw new Error("expected an error")
    expect(refused.error).toContain("no release version")
  })
})
