// Completion audit is the escaped-defect source: a merged item the audit returns was
// accepted by review and failed later. This test drives the real audit over a
// throwaway repository with a failing verify directive and checks that the run
// report records the escaped defects, measures precision and opens the durable
// ticket when it falls below threshold.

import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { run } from "../../../src/nocowboy/roadmap/audit"
import {
  loadReviewQuality,
  recordAdversarialReview,
  recordReviewVerdict,
  renderReviewQuality,
  summarizeReviewQuality,
} from "../../../src/nocowboy/roadmap/review-quality"

const roots: string[] = []
const T0 = Date.parse("2026-11-08T10:00:00.000Z")
const SETTINGS = { sampleEvery: 1, precisionThreshold: 0.8 }

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-review-quality-audit-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(join(root, "README.md"), "initial\n")
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(
    join(root, "docs", "roadmap.json"),
    JSON.stringify(
      {
        features: ["a", "b"].map((id) => ({
          id,
          title: id.toUpperCase(),
          status: "merged",
          version: "v1.27.0",
          verify: [{ type: "file", path: `./missing-${id}.txt` }],
        })),
      },
      null,
      2,
    ) + "\n",
  )
  writeFileSync(join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "seed merged items with failing directives")
  return root
}

function accept(root: string, runId: string, item: string) {
  const recorded = recordReviewVerdict({
    root,
    run: runId,
    item,
    verdict: "APPROVED",
    reviewerModel: "vendor-b/model-b",
    authorModel: "vendor-a/model-a",
    reviewedTree: `tree-${item}`,
    requiredChecks: [],
    settings: SETTINGS,
    at: T0,
  })
  if (!recorded.ok) throw new Error(recorded.error)
  return recorded
}

describe("completion-audit quality report", () => {
  it("records escaped defects, prints precision and opens a ticket below threshold", async () => {
    const root = tmpRepo()
    const runId = "run-audit"
    accept(root, runId, "a")
    accept(root, runId, "b")
    const confirmed = recordAdversarialReview({
      root,
      run: runId,
      item: "a",
      reviewerModel: "vendor-c/model-c",
      verdict: "REJECTED",
      findings: ["the missing file is never created"],
      at: T0,
    })
    expect(confirmed.ok).toBe(true)

    const result = await run({ root, command: "false", fullReport: false, run: runId })

    expect(result.ok).toBe(false)
    expect(result.returned.sort()).toEqual(["a", "b"])
    // Both merged items were accepted by this run and then returned: two
    // escaped defects, measured against the reviewer that approved them.
    expect(result.reviewQuality?.escaped).toBe(2)
    expect(result.reviewQuality?.accepted).toBe(2)
    // Only `a` received the adversarial second look; `b` is still pending, so
    // precision is measured over the one re-review that actually happened.
    expect(result.reviewQuality?.reReviewed).toBe(1)
    expect(result.reviewQuality?.pending).toBe(1)
    expect(result.reviewQuality?.confirmed).toBe(1)
    expect(result.reviewQuality?.precision).toBe(0)
    expect(result.reviewQuality?.belowThreshold).toBe(true)
    const text = renderReviewQuality(result.reviewQuality!)
    expect(text).toContain("precision 0.0%")
    expect(text).toContain("escaped 2/2")

    // The durable record: a backlog ticket, not a warning that scrolls away.
    expect(result.qualityTicket?.opened).toBe(true)
    expect(result.qualityTicket?.path).toBe("docs/backlog/1.27.0/review-quality-guard-run-audit.md")
    expect(existsSync(join(root, result.qualityTicket!.path!))).toBe(true)
    expect(result.warnings.some((line) => line.includes("precision is below threshold"))).toBe(true)

    // The record survives the audit: the events are the reviewer's, not the
    // audit's, and a second read still shows the confirmed finding.
    const log = loadReviewQuality(root, runId)
    expect(log.events.filter((event) => event.kind === "escaped")).toHaveLength(2)
    const summary = summarizeReviewQuality({ run: runId, events: log.events })
    expect(summary.confirmedTexts).toEqual(["the missing file is never created"])
  })

  it("records no escaped defect for a merged item this run never reviewed", async () => {
    const root = tmpRepo()
    const result = await run({ root, command: "false", fullReport: false, run: "run-empty" })

    expect(result.ok).toBe(false)
    expect(result.returned.sort()).toEqual(["a", "b"])
    expect(result.reviewQuality?.accepted).toBe(0)
    expect(result.reviewQuality?.escaped).toBe(0)
    expect(result.reviewQuality?.belowThreshold).toBe(false)
    expect(loadReviewQuality(root, "run-empty").events).toHaveLength(0)
  })

  it("does not count a missing merge proof as an escaped review defect", async () => {
    const root = tmpRepo()
    // `a` proves its directive and is promoted; `c` carries a merge SHA that is
    // not in the trunk, so the PASS returns it for bookkeeping, not for a code
    // defect. That return must not lower reviewer precision.
    const roadmapPath = join(root, "docs", "roadmap.json")
    const roadmap = JSON.parse(readFileSync(roadmapPath, "utf-8")) as { features: Array<Record<string, unknown>> }
    roadmap.features = [
      { id: "a", status: "merged", verify: [{ type: "file", path: "./README.md" }] },
      { id: "c", status: "merged", verify: [{ type: "file", path: "./README.md" }], review: { merged_sha: "a".repeat(40) } },
    ]
    writeFileSync(roadmapPath, JSON.stringify(roadmap, null, 2) + "\n")
    git(root, "add", "-A")
    git(root, "commit", "-m", "seed proven and unproven merged items")

    const runId = "run-proof"
    accept(root, runId, "a")
    accept(root, runId, "c")
    const result = await run({ root, command: "true", fullReport: false, run: runId })

    // Rejecting the unproven item trips the promotion invariant, so the audit
    // reports FAIL even though every directive passed. That is bookkeeping,
    // not a review escape.
    expect(result.ok).toBe(false)
    expect(result.promoted).toEqual(["a"])
    expect(result.returned).toEqual(["c"])
    expect(result.reviewQuality?.accepted).toBe(2)
    expect(result.reviewQuality?.escaped).toBe(0)
    expect(loadReviewQuality(root, runId).events.filter((event) => event.kind === "escaped")).toHaveLength(0)
  })

  it("keeps the audit untouched when no run is attached", async () => {
    const root = tmpRepo()
    const result = await run({ root, command: "false", fullReport: false })
    expect(result.reviewQuality).toBeUndefined()
    expect(result.qualityTicket).toBeUndefined()
    expect(existsSync(join(root, "docs", "backlog"))).toBe(false)
    // The roadmap result is still committed and correct.
    const roadmap = JSON.parse(readFileSync(join(root, "docs", "roadmap.json"), "utf-8")) as {
      features: Array<{ status: string }>
    }
    expect(roadmap.features.every((feature) => feature.status === "in_progress")).toBe(true)
  })
})
