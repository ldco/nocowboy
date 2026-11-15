import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { advance, drive, readPipelineState, writePipelineState, type ItemPipelineState } from "@/nocowboy/roadmap/item-pipeline"
import { recordMergeFailures } from "@/nocowboy/roadmap/merge-failure"
import { worktreeTree, writeReviewSection, type ReviewSection } from "@/nocowboy/roadmap/merge-artifact"
import { start, worktreePath } from "@/nocowboy/roadmap/task-worktree"
import { writeTaskRecord } from "@/nocowboy/roadmap/worker-session"
import { MAX_VERIFY_CYCLES, escalationReason, exhaustedFinding, refuseMerge } from "@/nocowboy/roadmap/verify-budget"
import { escalateMergeStop } from "@/nocowboy/roadmap/auto-merge"
import { readStageNotes } from "@/nocowboy/session/preflight-stages"

const roots: string[] = []
const fixed = new Date("2026-02-01T00:00:00.000Z")
const report = "FAIL ui-02\n[stack-digest] base_image_update_available: the pinned base image is behind"

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`)
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-verify-budget-"))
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

const failure = (at: string) => ({ id: "ui-02", at, reason: "verify" as const, report, output: "" })

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("the verify budget", () => {
  it("counts one refusal once and hands the second one to a human", () => {
    expect(refuseMerge({ failure: undefined, consumedAt: undefined, verifyCycles: undefined })).toEqual({ kind: "consumed" })
    const first = refuseMerge({ failure: { at: "t1", report }, consumedAt: undefined, verifyCycles: undefined })
    expect(first.kind).toBe("retry")
    expect(first).toMatchObject({ verifyCycles: 1, report })
    expect(refuseMerge({ failure: { at: "t1", report }, consumedAt: "t1", verifyCycles: 1 })).toEqual({ kind: "consumed" })
    const second = refuseMerge({ failure: { at: "t2", report }, consumedAt: "t1", verifyCycles: 1 })
    if (second.kind !== "exhausted") throw new Error("expected the second refusal to block")
    expect(second.verifyCycles).toBe(MAX_VERIFY_CYCLES)
    expect(second.finding).toContain(report)
    expect(second.finding).toContain("2 time(s)")
  })
})

describe("the escalation says what actually happened", () => {
  it("names the spent budget, not a missing verify directive, and files once", async () => {
    const root = tmpRepo()
    const reasons: string[] = []
    const file = (async (_name: string, args: { reason: string }) => {
      reasons.push(args.reason)
      return { ok: true, text: "" }
    }) as any
    const finding = exhaustedFinding(report, MAX_VERIFY_CYCLES)
    const stopped = { kind: "stopped" as const, id: "ui-02", reason: "verify" as const, error: finding, conflicts: [], at: fixed.toISOString() }
    const text = escalationReason("ui-02", finding, MAX_VERIFY_CYCLES)
    expect(escalateMergeStop(root, undefined, stopped, file, text)).toBe(true)
    await Promise.resolve()
    expect(reasons[0]).toContain("Verify budget spent for \"ui-02\"")
    expect(reasons[0]).toContain(report)
    expect(reasons[0]).not.toContain("no runnable verify directive")
    expect(escalateMergeStop(root, undefined, stopped, file, text)).toBe(false)
    await Promise.resolve()
    expect(reasons.length).toBe(1)
  })
})

describe("the counter is durable", () => {
  it("survives a restart and defaults to zero for an older state file", () => {
    const root = tmpRepo()
    const state: ItemPipelineState = { id: "ui-02", stage: "rejected", cycles: 0, findings: [report], updatedAt: fixed.toISOString() }
    writePipelineState(root, { ...state, verifyCycles: MAX_VERIFY_CYCLES })
    expect(readPipelineState(root, "ui-02")).toEqual({ ...state, verifyCycles: MAX_VERIFY_CYCLES })
    writePipelineState(root, state)
    expect(readPipelineState(root, "ui-02")?.verifyCycles).toBe(0)
  })
})

describe("a verifier refusal stops looping", () => {
  function state(extra: Partial<ItemPipelineState> = {}): ItemPipelineState {
    return { id: "ui-02", stage: "merging", cycles: 0, findings: [], updatedAt: "t0", ...extra }
  }

  it("returns the item to its worker on the first refusal, without a review cycle", () => {
    const first = advance({ id: "ui-02", previous: state(), facts: { roadmapStatus: "in_review", mergeFailure: failure("t1") }, at: "t2" })
    expect(first.state.stage).toBe("rejected")
    expect(first.state.verifyCycles).toBe(1)
    expect(first.state.cycles).toBe(0)
    expect(first.action.kind).toBe("none")
    const again = advance({ id: "ui-02", previous: first.state, facts: { roadmapStatus: "in_review", mergeFailure: failure("t1") }, at: "t3" })
    expect(again.state.verifyCycles).toBe(1)
    expect(again.state.stage).toBe("rejected")
  })

  it("blocks on the second refusal and names it in the finding", () => {
    const first = advance({ id: "ui-02", previous: state(), facts: { roadmapStatus: "in_review", mergeFailure: failure("t1") }, at: "t2" })
    const second = advance({ id: "ui-02", previous: first.state, facts: { roadmapStatus: "in_review", mergeFailure: failure("t2") }, at: "t3" })
    expect(second.state.stage).toBe("blocked")
    expect(second.state.verifyCycles).toBe(MAX_VERIFY_CYCLES)
    expect(second.state.cycles).toBe(0)
    expect(second.action.kind).toBe("block")
    const finding = second.action.kind === "block" ? second.action.finding : ""
    expect(finding).toContain(report)
    expect(finding).toContain("A human decides")
    expect(second.event?.kind).toBe("blocked")
    // The blocked reason is durable: a restart and the preflight read it back.
    expect(second.state.findings.join("\n")).toContain("A human decides")
    const root = tmpRepo()
    writePipelineState(root, second.state)
    const persisted = readPipelineState(root, "ui-02")
    if (!persisted) throw new Error("expected the blocked state to be persisted")
    const restart = advance({ id: "ui-02", previous: persisted, facts: { roadmapStatus: "blocked" }, at: "t4" })
    expect(restart.state.findings.join("\n")).toContain("A human decides")
    expect(readStageNotes(root, ["ui-02"])["ui-02"]?.finding).toContain("base_image_update_available")
    // A third refusal never happens: the blocked row is frozen for a human.
    const third = advance({ id: "ui-02", previous: second.state, facts: { roadmapStatus: "in_review", mergeFailure: failure("t3") }, at: "t4" })
    expect(third.state.stage).toBe("blocked")
    expect(third.state.verifyCycles).toBe(MAX_VERIFY_CYCLES)
  })

  it("does not re-arm a blocked item on a fresh APPROVED verdict", () => {
    const blocked = state({ stage: "blocked", verifyCycles: MAX_VERIFY_CYCLES, findings: [report], lastVerdictAt: "v1" })
    const verdict = { verdict: "APPROVED" as const, current: true, findings: [], at: "v2" }
    const frozen = advance({ id: "ui-02", previous: blocked, facts: { roadmapStatus: "in_review", review: verdict }, at: "t2" })
    expect(frozen.state.stage).toBe("blocked")
    expect(frozen.action.kind).toBe("none")
    const rearmed = advance({ id: "ui-02", previous: blocked, facts: { roadmapStatus: "in_progress" }, at: "t3" })
    expect(rearmed.state.stage).toBe("working")
    expect(rearmed.state.cycles).toBe(0)
  })

  it("keeps the review budget separate from the verify budget", () => {
    const rejected = { verdict: "REJECTED" as const, current: true, findings: ["AC1: no test"], at: "v1" }
    const first = advance({ id: "ui-02", previous: state(), facts: { roadmapStatus: "in_review", review: rejected }, at: "t1" })
    expect(first.state.cycles).toBe(1)
    const second = advance({ id: "ui-02", previous: first.state, facts: { roadmapStatus: "in_review", review: { ...rejected, at: "v2" } }, at: "t2" })
    expect(second.state.stage).toBe("blocked")
    expect(second.state.verifyCycles).toBeUndefined()
  })
})

describe("the driver escalates a spent verify budget to a human", () => {
  it("escalates once, only when the budget is what blocked the item", async () => {
    const root = tmpRepo()
    const started = await start({ root, id: "ui-02" })
    if (!started.ok) throw new Error(started.error)
    const directory = worktreePath(root, "ui-02")
    writeFileSync(path.join(directory, "ui.txt"), "ui\n")
    writeTaskRecord(root, "ui-02", "worker", { state: "completed", attempts: 0 })
    expect((await drive({ root, width: 1, now: fixed, beginReview: () => ({ ok: true }) })).started).toEqual(["ui-02"])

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

    const escalated: string[] = []
    const seam = { escalate: (id: string, _finding: string, cycles: number) => escalated.push(`${id}:${cycles}`) }
    recordMergeFailures(root, [{ id: "ui-02", report, output: "raw" }], "2026-02-01T00:02:00.000Z")
    await drive({ root, width: 1, now: fixed, block: () => ({ ok: true }), ...seam })
    expect(readPipelineState(root, "ui-02")?.stage).toBe("rejected")
    expect(escalated).toEqual([])

    recordMergeFailures(root, [{ id: "ui-02", report, output: "raw" }], "2026-02-01T00:03:00.000Z")
    await drive({ root, width: 1, now: fixed, block: () => ({ ok: true }), ...seam })
    expect(readPipelineState(root, "ui-02")?.stage).toBe("blocked")
    expect(escalated).toEqual([`ui-02:${MAX_VERIFY_CYCLES}`])

    await drive({ root, width: 1, now: fixed, block: () => ({ ok: true }), ...seam })
    expect(escalated).toEqual([`ui-02:${MAX_VERIFY_CYCLES}`])
  })
})
