import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MAX_REVIEW_CYCLES,
  PIPELINE_PREREQUISITES,
  advance,
  admit,
  clearPipelineState,
  digestPipelineEvents,
  drive,
  pipelineReadiness,
  readPipelineState,
  readPipelineReadiness,
  writePipelineState,
  type ItemPipelineState,
} from "@/nocowboy/roadmap/item-pipeline"
import { readFeatureStatus, readRoadmapMerged } from "@/nocowboy/roadmap/archive"
import { recordWorkerSession, shouldResumeRecorded, writeTaskRecord } from "@/nocowboy/roadmap/worker-session"
import { worktreeTree, writeReviewSection, type ReviewSection } from "@/nocowboy/roadmap/merge-artifact"
import { finish, finishQueue, review, start, worktreePath } from "@/nocowboy/roadmap/task-worktree"
import { applyVerdict } from "@/nocowboy/roadmap/auto-merge"

const roots: string[] = []

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  }
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(input: { prereqs?: boolean; features?: Array<Record<string, unknown>> } = {}): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-item-pipeline-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  const prerequisites = (input.prereqs ?? true)
    ? PIPELINE_PREREQUISITES.map((id) => ({ id, title: id, status: "done" }))
    : []
  const features =
    input.features ??
    [
      { id: "a", title: "A", status: "in_progress", verify: ["test -f a.txt"] },
      { id: "b", title: "B", status: "in_progress", verify: ["test -f b.txt"] },
    ]
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ features: [...prerequisites, ...features] }, null, 2) + "\n",
  )
  writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

async function startItem(root: string, id: string): Promise<string> {
  const started = await start({ root, id })
  expect(started.ok).toBe(true)
  if (!started.ok) throw new Error(started.error)
  return started.info.directory
}

function workerState(root: string, id: string, state: "running" | "completed" | "interrupted"): void {
  writeTaskRecord(root, id, "worker", { state, attempts: state === "interrupted" ? 1 : 0 })
}

interface ReviewOptions {
  verdict?: "APPROVED" | "REJECTED"
  at?: string
  ac?: ReviewSection["ac"]
}

/** Write the reviewer verdict against the worktree's CURRENT tree. */
function recordReview(root: string, id: string, options: ReviewOptions = {}): string {
  const tree = worktreeTree(worktreePath(root, id))
  if (!tree.ok) throw new Error(tree.error)
  const written = writeReviewSection(root, id, {
    verdict: options.verdict ?? "APPROVED",
    reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
    author: { agent: "worker", model: "worker-vendor/model-a" },
    reviewed_tree: tree.tree,
    ac: options.ac ?? [{ id: "AC1", status: "pass", evidence: "covered by the item-pipeline tests" }],
    checks: [],
    at: options.at ?? "2026-01-01T00:00:00.000Z",
  })
  if (!written.ok) throw new Error(written.error)
  return tree.tree
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const fixed = new Date("2026-01-02T00:00:00.000Z")

describe("activation gate: merge queue + auto-merge must be green", () => {
  it("lists every prerequisite feature that is not done", () => {
    expect(pipelineReadiness([])).toEqual({ ready: false, missing: [...PIPELINE_PREREQUISITES] })
    expect(
      pipelineReadiness([{ id: PIPELINE_PREREQUISITES[0], status: "done" }]),
    ).toEqual({ ready: false, missing: [PIPELINE_PREREQUISITES[1]] })
    expect(
      pipelineReadiness(PIPELINE_PREREQUISITES.map((id) => ({ id, status: "done" }))),
    ).toEqual({ ready: true, missing: [] })
  })

  it("reads the gate from the trunk roadmap, including the finished archive", () => {
    const root = tmpRepo({ prereqs: false })
    expect(readPipelineReadiness(root).ready).toBe(false)
    // A prerequisite moved to history still counts: the archive is part of the ledger.
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      JSON.stringify({ features: [{ id: "a", status: "in_progress" }] }),
    )
    writeFileSync(
      path.join(root, "docs", "roadmap-finished.json"),
      JSON.stringify({ features: PIPELINE_PREREQUISITES.map((id) => ({ id, status: "done" })) }),
    )
    git(root, "add", "-A")
    git(root, "commit", "-m", "archive prerequisites")
    expect(readPipelineReadiness(root)).toEqual({ ready: true, missing: [] })
  })

  it("refuses to advance any item when the project disables the pipeline", async () => {
    const root = tmpRepo({ prereqs: false })
    await startItem(root, "a")
    workerState(root, "a", "completed")

    // ADR-026: activation is explicit config. `enabled: false` is the opt-out.
    const result = await drive({ root, width: 4, now: fixed, enabled: false })

    expect(result.ready).toBe(false)
    expect(result.missing).toEqual([])
    expect(result.started).toEqual([])
    // Nothing was moved into review or cached: the pipeline did not activate.
    expect(readFeatureStatus(root, "a")).toBe("in_progress")
    expect(readPipelineState(root, "a")).toBeUndefined()
  })

  it("activates by default even when the roadmap lacks the harness feature ids", async () => {
    // The old gate required two harness features to be `done` in THIS roadmap;
    // ADR-026 decouples activation from the roadmap's contents.
    const root = tmpRepo({ prereqs: false })
    await startItem(root, "a")
    workerState(root, "a", "completed")

    const result = await drive({ root, width: 4, now: fixed })
    expect(result.ready).toBe(true)
  })
})

describe("per-item stages: a fast item does not wait for the batch", () => {
  it("reviews and merges A while B is still working", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    workerState(root, "a", "completed")
    workerState(root, "b", "running")

    // The harness moves only the finished item into the reviewer stage.
    const first = await drive({ root, width: 2, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(first.ready).toBe(true)
    expect(first.started).toEqual(["a"])
    expect(readFeatureStatus(root, "a")).toBe("in_review")
    expect(readFeatureStatus(root, "b")).toBe("in_progress")
    expect(first.text).toContain("a: its worker finished")
    expect(first.text).not.toContain("b: its worker finished")

    // A's verdict merges it through the queue; B has not even finished.
    recordReview(root, "a")
    const merged = await applyVerdict({ root, id: "a", verdict: "APPROVED" })
    expect(merged.outcome).toBe("merged")
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(readFeatureStatus(root, "a")).toBe("merged")

    // B remains in flight exactly as before; A's merge did not touch it.
    const second = await drive({ root, width: 2, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(second.states.find((state) => state.id === "a")?.stage).toBe("merged")
    expect(second.states.find((state) => state.id === "b")?.stage).toBe("working")
    expect(readFeatureStatus(root, "b")).toBe("in_progress")
    expect(existsSync(path.join(root, "b.txt"))).toBe(false)
    expect(second.started).toEqual([])
  })

  it("reduces a merge to a report line and surfaces exceptions as events", () => {
    const merged = digestPipelineEvents([{ kind: "merged", id: "a", at: fixed.toISOString() }])
    expect(merged.merged).toEqual(["a"])
    expect(merged.text).toBe("")

    const rejected = digestPipelineEvents([
      { kind: "resumed", id: "b", findings: ["AC AC2: test fails"], cycles: 1, workerTaskID: "ses_w", at: fixed.toISOString() },
      { kind: "blocked", id: "c", finding: "AC AC3: missing endpoint", at: fixed.toISOString() },
      { kind: "conflict", id: "d", error: "rebase stopped", conflicts: ["src/x.ts"], at: fixed.toISOString() },
    ])
    expect(rejected.text).toContain("Resume the SAME worker (task_id ses_w)")
    expect(rejected.text).toContain("AC AC2: test fails")
    expect(rejected.text).toContain("BLOCKED")
    expect(rejected.text).toContain("src/x.ts")
  })
})

describe("review is bound to the item's worktree and its current tree", () => {
  it("refuses approve without a current verdict and accepts one for the reviewed tree", async () => {
    const root = tmpRepo({ features: [{ id: "a", status: "in_progress", verify: ["test -f a.txt"] }] })
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    workerState(root, "a", "completed")

    const staged = await drive({ root, width: 1, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(staged.started).toEqual(["a"])
    expect(readFeatureStatus(root, "a")).toBe("in_review")

    // No verdict exists yet: approve refuses instead of trusting the stage.
    const { approve } = await import("@/nocowboy/roadmap/task-worktree")
    const noVerdict = await approve({ root, id: "a" })
    expect(noVerdict.ok).toBe(false)
    if (!noVerdict.ok) expect(noVerdict.error).toContain("no review verdict")

    recordReview(root, "a")
    const approved = await approve({ root, id: "a" })
    expect(approved.ok).toBe(true)

    // The worker edits after the verdict: the reviewer saw different code.
    writeFileSync(path.join(a, "a.txt"), "changed after review\n")
    git(a, "add", "-A")
    git(a, "commit", "-m", "fix after review")
    const stale = await approve({ root, id: "a" })
    expect(stale.ok).toBe(false)
    if (!stale.ok) expect(stale.error).toContain("stale review")

    // The pipeline must not treat a stale APPROVED verdict as mergeable.
    const afterDrift = await drive({ root, width: 1, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(afterDrift.states.find((state) => state.id === "a")?.stage).not.toBe("merging")
  })
})

describe("same worker/reviewer session and the two-cycle review budget", () => {
  it("resumes by task_id and blocks after the second rejected review", async () => {
    const root = tmpRepo({ features: [{ id: "a", status: "in_progress", verify: ["test -f a.txt"] }] })
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    recordWorkerSession(root, "a", "worker", "ses_worker_a")
    recordWorkerSession(root, "a", "reviewer", "ses_reviewer_a")
    workerState(root, "a", "completed")

    const staged = await drive({ root, width: 1, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(staged.started).toEqual(["a"])

    // First rejected cycle: resume the SAME worker, never a fresh one.
    recordReview(root, "a", {
      verdict: "REJECTED",
      at: "2026-01-02T00:01:00.000Z",
      ac: [{ id: "AC1", status: "fail", evidence: "a.txt is not written" }],
    })
    const first = await drive({ root, width: 1, now: fixed, beginReview: (id) => review({ root, id }) })
    const firstState = readPipelineState(root, "a")
    expect(firstState?.cycles).toBe(1)
    expect(firstState?.stage).toBe("rejected")
    expect(firstState?.workerTaskID).toBe("ses_worker_a")
    expect(firstState?.reviewerTaskID).toBe("ses_reviewer_a")
    expect(first.text).toContain("Resume the SAME worker (task_id ses_worker_a)")
    expect(first.text).toContain("resuming the same reviewer (task_id ses_reviewer_a)")
    expect(first.blocked).toEqual([])
    // The recorded sessions are the ones the task tool resumes.
    expect(shouldResumeRecorded({ recordedID: firstState?.workerTaskID, found: true, parentMatches: true })).toBe(true)
    expect(shouldResumeRecorded({ recordedID: firstState?.reviewerTaskID, found: true, parentMatches: true })).toBe(true)

    // Re-reading the same rejection on a later step neither recounts the cycle
    // nor flips the item back to the reviewer stage: it waits for its fix.
    const reread = await drive({ root, width: 1, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(reread.text).toBe("")
    expect(readPipelineState(root, "a")?.stage).toBe("rejected")
    expect(readPipelineState(root, "a")?.cycles).toBe(1)

    // The worker fixes it; the second review is still rejected.
    writeFileSync(path.join(a, "a.txt"), "fixed but still wrong\n")
    git(a, "add", "-A")
    git(a, "commit", "-m", "attempt a fix")
    recordReview(root, "a", {
      verdict: "REJECTED",
      at: "2026-01-02T00:02:00.000Z",
      ac: [{ id: "AC1", status: "fail", evidence: "a.txt still lacks the endpoint" }],
    })
    const second = await drive({ root, width: 1, now: fixed, beginReview: (id) => review({ root, id }) })
    const secondState = readPipelineState(root, "a")
    expect(secondState?.cycles).toBe(MAX_REVIEW_CYCLES)
    expect(secondState?.stage).toBe("blocked")
    expect(second.blocked).toEqual(["a"])
    expect(second.text).toContain(`BLOCKED after ${MAX_REVIEW_CYCLES} review cycles`)
    expect(second.text).toContain("a.txt still lacks the endpoint")
    // The roadmap is blocked, so no third worker is dispatched for it.
    expect(readFeatureStatus(root, "a")).toBe("blocked")

    // A later step re-reads the same verdict but must not count it again.
    const third = await drive({ root, width: 1, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(third.text).toBe("")
    expect(third.blocked).toEqual([])
    expect(readPipelineState(root, "a")?.cycles).toBe(MAX_REVIEW_CYCLES)
  })
})

describe("concurrency width bounds provider and local resources", () => {
  it("admits only the room left after the workers still running", () => {
    const state = (id: string, stage: ItemPipelineState["stage"]): ItemPipelineState => ({
      id,
      stage,
      cycles: 0,
      findings: [],
      updatedAt: fixed.toISOString(),
    })
    const states = [state("running-1", "working"), state("running-2", "reviewing")]

    // Two slots are busy with work that has NOT finished; one finished candidate.
    expect(admit({ width: 2, states, candidates: ["finished"] })).toEqual([])
    expect(admit({ width: 3, states, candidates: ["finished"] })).toEqual(["finished"])
    // A finished candidate frees its own slot: it is no longer a running worker.
    expect(admit({ width: 2, states: [state("candidate", "working")], candidates: ["candidate"] })).toEqual([
      "candidate",
    ])
  })

  it("moves at most W finished items into review in one step", async () => {
    const root = tmpRepo({
      features: [
        { id: "a", status: "in_progress", verify: ["test -f a.txt"] },
        { id: "b", status: "in_progress", verify: ["test -f b.txt"] },
      ],
    })
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    workerState(root, "a", "completed")
    workerState(root, "b", "completed")

    const narrow = await drive({ root, width: 1, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(narrow.started).toHaveLength(1)
    // The other finished worker stays in its slot until the next step admits it.
    const statuses = [readFeatureStatus(root, "a"), readFeatureStatus(root, "b")]
    expect(statuses.filter((status) => status === "in_review")).toHaveLength(1)
    expect(statuses.filter((status) => status === "in_progress")).toHaveLength(1)

    const wide = await drive({ root, width: 2, now: fixed, beginReview: (id) => review({ root, id }) })
    expect(wide.started).toEqual(["b"])
    expect(readFeatureStatus(root, "a")).toBe("in_review")
    expect(readFeatureStatus(root, "b")).toBe("in_review")
  })
})

describe("pure stage reducer", () => {
  it("keeps an APPROVED-but-stale verdict out of the merge stage", () => {
    const result = advance({
      id: "a",
      previous: undefined,
      facts: {
        roadmapStatus: "in_review",
        workerCompleted: true,
        review: { verdict: "APPROVED", current: false, findings: [], at: "2026-01-01T00:00:00.000Z" },
      },
      at: fixed.toISOString(),
    })
    expect(result.state.stage).toBe("reviewing")
    expect(result.action).toEqual({ kind: "none" })
  })

  it("treats a merge event as a report line and a conflict as an exception", () => {
    const merged = advance({
      id: "a",
      previous: { id: "a", stage: "merging", cycles: 0, findings: [], updatedAt: fixed.toISOString() },
      facts: { roadmapStatus: "merged" },
      at: fixed.toISOString(),
    })
    expect(merged.event).toEqual({ kind: "merged", id: "a", at: fixed.toISOString() })
    expect(merged.action.kind).toBe("none")

    const conflict = advance({
      id: "a",
      previous: { id: "a", stage: "merging", cycles: 0, findings: [], updatedAt: fixed.toISOString() },
      facts: { roadmapStatus: "in_review", conflict: { error: "rebase failed", conflicts: ["src/x.ts"] } },
      at: fixed.toISOString(),
    })
    expect(conflict.event?.kind).toBe("conflict")
    expect(conflict.state.stage).toBe("merging")
  })
})

  it("grants a fresh review budget when a human re-opens a blocked item", () => {
    const blocked: ItemPipelineState = {
      id: "a",
      stage: "blocked",
      cycles: MAX_REVIEW_CYCLES,
      findings: ["AC1: still broken"],
      lastVerdictAt: "2026-01-01T00:00:00.000Z",
      updatedAt: fixed.toISOString(),
    }
    const reopened = advance({
      id: "a",
      previous: blocked,
      facts: { roadmapStatus: "in_progress" },
      at: fixed.toISOString(),
    })
    expect(reopened.state.stage).toBe("working")
    expect(reopened.state.cycles).toBe(0)
    expect(reopened.state.findings).toEqual([])
    // The old rejected verdict is still deduped: it cannot block the re-opened
    // item again without a fresh review.
    expect(reopened.state.lastVerdictAt).toBe("2026-01-01T00:00:00.000Z")
  })

describe("stale verdicts are the reason the pipeline must run on the merge queue", () => {
  it("single-item finish after a neighbour's merge requires a re-review", async () => {
    const root = tmpRepo({
      features: [
        { id: "a", status: "in_review", verify: ["test -f a.txt"] },
        { id: "b", status: "in_review", verify: ["test -f b.txt"] },
      ],
    })
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")

    // A merges real code after B's verdict was recorded.
    expect((await finishQueue({ root, ids: ["a"] })).ok).toBe(true)

    // A single-item finish cannot re-anchor: B must be reviewed again.
    const strict = await finish({ root, id: "b" })
    expect(strict.ok).toBe(false)
    if (!strict.ok) expect(strict.error).toContain("stale review")
    expect(existsSync(path.join(root, "b.txt"))).toBe(false)
    expect(readFeatureStatus(root, "b")).toBe("in_review")
    expect(existsSync(b)).toBe(true)
  })

  it("the same B review merges through the queue because it re-anchors the verified stack", async () => {
    const root = tmpRepo({
      features: [
        { id: "a", status: "in_review", verify: ["test -f a.txt"] },
        { id: "b", status: "in_review", verify: ["test -f b.txt"] },
      ],
    })
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")

    expect((await finishQueue({ root, ids: ["a"] })).ok).toBe(true)
    const queued = await finishQueue({ root, ids: ["b"], reanchor: true })

    expect(queued.ok).toBe(true)
    expect(queued.merged).toEqual(["b"])
    expect(existsSync(path.join(root, "b.txt"))).toBe(true)
    expect(readFeatureStatus(root, "b")).toBe("merged")
  })
})

describe("markFeatureBlocked", () => {
  it("records the exact finding once and refuses to downgrade merged work", async () => {
    const { markFeatureBlocked } = await import("@/nocowboy/roadmap/archive")
    const root = tmpRepo({ features: [{ id: "a", status: "in_progress" }] })

    const first = markFeatureBlocked(root, "a", "AC AC2: endpoint missing", "2026-01-02T00:00:00.000Z")
    expect(first.ok).toBe(true)
    expect(first.changed).toBe(true)
    expect(readFeatureStatus(root, "a")).toBe("blocked")
    const row = readRoadmapMerged(root).data?.features?.find((feature) => feature.id === "a")
    expect(row?.notes).toContain("AC AC2: endpoint missing")

    // Idempotent: the first finding is kept.
    const second = markFeatureBlocked(root, "a", "a different reason")
    expect(second).toEqual({ ok: true, changed: false, warnings: [] })

    // A merged/done row cannot be blocked by a late verdict.
    const mergedRoot = tmpRepo({ features: [{ id: "b", status: "merged" }] })
    const refused = markFeatureBlocked(mergedRoot, "b", "late finding")
    expect(refused.ok).toBe(false)
    expect(readFeatureStatus(mergedRoot, "b")).toBe("merged")
  })
})

describe("durable pipeline state", () => {
  it("round-trips and clears an item's state", () => {
    const root = tmpRepo()
    const state: ItemPipelineState = {
      id: "a",
      stage: "reviewing",
      cycles: 1,
      findings: ["AC1: nope"],
      lastVerdictAt: "2026-01-01T00:00:00.000Z",
      workerTaskID: "ses_w",
      reviewerTaskID: "ses_r",
      updatedAt: fixed.toISOString(),
    }
    writePipelineState(root, state)
    expect(readPipelineState(root, "a")).toEqual(state)
    clearPipelineState(root, "a")
    expect(readPipelineState(root, "a")).toBeUndefined()
  })
})
