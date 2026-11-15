import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { advance, drive, readPipelineState, type ItemPipelineState } from "@/nocowboy/roadmap/item-pipeline"
import { mergeFailurePath, readMergeFailure, recordMergeFailures } from "@/nocowboy/roadmap/merge-failure"
import { readStageNotes } from "@/nocowboy/session/preflight-stages"
import { worktreeTree, writeReviewSection, type ReviewSection } from "@/nocowboy/roadmap/merge-artifact"
import { start, worktreePath } from "@/nocowboy/roadmap/task-worktree"
import { writeTaskRecord } from "@/nocowboy/roadmap/worker-session"

const roots: string[] = []
const fixed = new Date("2026-02-01T00:00:00.000Z")
const report = "FAIL ui-02\n[stack-digest] base_image_update_available: the pinned base image is behind"

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-merge-failure-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ features: [{ id: "ui-02", title: "UI", status: "in_progress", verify: ["test -f ui.txt"] }] }, null, 2),
  )
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("durable verifier failure", () => {
  it("round-trips one record per item and ignores a foreign or broken file", () => {
    const root = tmpRepo()
    expect(readMergeFailure(root, "ui-02")).toBeUndefined()
    expect(recordMergeFailures(root, [{ id: "ui-02", report, output: "x".repeat(9000) }], fixed.toISOString())).toEqual(["ui-02"])
    const stored = readMergeFailure(root, "ui-02")
    expect(stored?.reason).toBe("verify")
    expect(stored?.report).toBe(report)
    expect(stored?.output.length).toBe(8_000)
    // A record for another id (a renamed directory) is not this item's fact.
    writeFileSync(mergeFailurePath(root, "ui-02"), JSON.stringify({ id: "other", at: "t", reason: "verify", report }))
    expect(readMergeFailure(root, "ui-02")).toBeUndefined()
    writeFileSync(mergeFailurePath(root, "ui-02"), "{not json")
    expect(readMergeFailure(root, "ui-02")).toBeUndefined()
  })

  it("turns the fact into `rejected` once, without spending a review cycle", () => {
    const previous: ItemPipelineState = { id: "ui-02", stage: "merging", cycles: 0, findings: [], lastVerdictAt: "v1", updatedAt: "t0" }
    const facts = { roadmapStatus: "in_review", mergeFailure: { id: "ui-02", at: "t1", reason: "verify" as const, report, output: "" } }
    const first = advance({ id: "ui-02", previous, facts, at: "t2" })
    expect(first.state.stage).toBe("rejected")
    expect(first.state.findings).toEqual([report])
    expect(first.state.cycles).toBe(0)
    expect(first.action.kind).toBe("none")
    // The same failure is consumed once: a later step must not re-emit it.
    const second = advance({ id: "ui-02", previous: first.state, facts, at: "t3" })
    expect(second.state.lastMergeFailureAt).toBe("t1")
    expect(second.state.findings).toEqual([report])
  })

  it("a refused merge consumes the approved verdict, so no retry re-enqueues it", () => {
    const verdict = { verdict: "APPROVED" as const, current: true, findings: [], at: "v1" }
    const previous: ItemPipelineState = { id: "ui-02", stage: "merging", cycles: 0, findings: [], updatedAt: "t0" }
    const failed = advance({
      id: "ui-02",
      previous,
      facts: { roadmapStatus: "in_review", review: verdict, mergeFailure: { id: "ui-02", at: "t1", reason: "verify", report, output: "" } },
      at: "t2",
    })
    expect(failed.state.lastVerdictAt).toBe("v1")
    // The next step sees the same approved verdict but must not queue it again.
    const retry = advance({ id: "ui-02", previous: failed.state, facts: { roadmapStatus: "in_review", review: verdict }, at: "t3" })
    expect(retry.action.kind).toBe("none")
    expect(retry.state.stage).toBe("rejected")
    // A NEW verdict for a fixed tree is fresh and merges again.
    const fresh = advance({
      id: "ui-02",
      previous: retry.state,
      facts: { roadmapStatus: "in_review", review: { ...verdict, at: "v2" } },
      at: "t4",
    })
    expect(fresh.action.kind).toBe("enqueue-merge")
    expect(fresh.state.stage).toBe("merging")
  })
})

describe("the driver carries the failure into the item's durable state", () => {
  it("marks an approved-but-unmerged item as needing its worker", async () => {
    const root = tmpRepo()
    const started = await start({ root, id: "ui-02" })
    if (!started.ok) throw new Error(started.error)
    const directory = worktreePath(root, "ui-02")
    writeFileSync(path.join(directory, "ui.txt"), "ui\n")
    writeTaskRecord(root, "ui-02", "worker", { state: "completed", attempts: 0 })
    const staged = await drive({ root, width: 1, now: fixed, beginReview: () => ({ ok: true }) })
    expect(staged.started).toEqual(["ui-02"])

    const tree = worktreeTree(directory)
    if (!tree.ok) throw new Error(tree.error)
    const review: ReviewSection = {
      verdict: "APPROVED",
      reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
      author: { agent: "worker", model: "worker-vendor/model-a" },
      reviewed_tree: tree.tree,
      ac: [{ id: "AC1", status: "pass", evidence: "ui.txt exists" }],
      checks: [],
      at: "2026-02-01T00:01:00.000Z",
    }
    expect(writeReviewSection(root, "ui-02", review).ok).toBe(true)
    await drive({ root, width: 1, now: fixed })
    expect(readPipelineState(root, "ui-02")?.stage).toBe("merging")

    // The merge queue isolated the item: record it durably and drive again.
    recordMergeFailures(root, [{ id: "ui-02", report, output: "raw verifier output" }], "2026-02-01T00:02:00.000Z")
    await drive({ root, width: 1, now: fixed })
    const state = readPipelineState(root, "ui-02")
    expect(state?.stage).toBe("rejected")
    expect(state?.findings).toEqual([report])
    // The preflight reads the SAME durable fact, so a restarted process names
    // the worker instead of dispatching a second reviewer.
    const stages = readStageNotes(root, ["ui-02"])
    expect(stages["ui-02"]?.stage).toBe("rejected")
    expect(stages["ui-02"]?.finding).toContain("FAIL ui-02")
    expect(stages["ui-02"]?.finding).toContain("base_image_update_available")
  })
})
