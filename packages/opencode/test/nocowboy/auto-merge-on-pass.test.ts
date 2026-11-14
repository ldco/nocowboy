import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  applyVerdict,
  digestEvents,
  drainPending,
  enqueuePending,
  mergeStopReason,
  readPending,
  recordRejection,
  takeMergeEvents,
} from "@/nocowboy/roadmap/auto-merge"
import {
  mergeArtifactPath,
  proofStagingPath,
  worktreeTree,
  writeReviewSection,
  type DomainCheck,
  type ReviewSection,
} from "@/nocowboy/roadmap/merge-artifact"
import { readFeatureStatus } from "@/nocowboy/roadmap/archive"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"
import { start, worktreePath } from "@/nocowboy/roadmap/task-worktree"
import type { BatchReviewVerdict } from "@/nocowboy/audit/batch-review"
import type { BatchReviewGate } from "@/nocowboy/audit/batch-review/production"

const roots: string[] = []

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  }
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-auto-merge-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify(
      {
        features: [
          { id: "a", title: "A", status: "in_review", verify: ["test -f a.txt"] },
          { id: "b", title: "B", status: "in_review", verify: ["test -f b.txt"] },
          { id: "c", title: "C", status: "in_review", verify: ["test -f c.txt"] },
        ],
      },
      null,
      2,
    ) + "\n",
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

interface ReviewOverrides {
  verdict?: "APPROVED" | "REJECTED"
  ac?: { id: string; status: "pass" | "fail" | "n/a"; evidence: string }[]
}

/** Write the reviewer's structured verdict for the worktree's CURRENT tree. */
function recordReview(root: string, id: string, overrides: ReviewOverrides = {}): string {
  const tree = worktreeTree(worktreePath(root, id))
  if (!tree.ok) throw new Error(tree.error)
  const written = writeReviewSection(root, id, {
    verdict: overrides.verdict ?? "APPROVED",
    reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
    author: { agent: "worker", model: "worker-vendor/model-a" },
    reviewed_tree: tree.tree,
    ac: overrides.ac ?? [{ id: "AC1", status: "pass", evidence: "covered by the auto-merge tests" }],
    checks: [],
    at: "2026-01-01T00:00:00.000Z",
  })
  if (!written.ok) throw new Error(written.error)
  return tree.tree
}

/**
 * Write a review section exactly as it lands on disk, bypassing the tool's own
 * gate. The auto-merge gate must refuse an incomplete chain even when the
 * staging file was produced by something other than review_verdict.
 */
function stageRawReview(root: string, id: string, review: ReviewSection): void {
  const file = proofStagingPath(root, id)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ version: 1, feature: id, review }) + "\n")
}

function reviewFor(root: string, id: string, overrides: Partial<ReviewSection> = {}): ReviewSection {
  const tree = worktreeTree(worktreePath(root, id))
  if (!tree.ok) throw new Error(tree.error)
  return {
    verdict: "APPROVED",
    reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
    author: { agent: "worker", model: "worker-vendor/model-a" },
    reviewed_tree: tree.tree,
    ac: [{ id: "AC1", status: "pass", evidence: "covered by the evidence-chain tests" }],
    checks: [],
    at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  }
}

function trunkSubjects(root: string): string[] {
  return git(root, "log", "--first-parent", "--format=%s")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
}

function verdict(overrides: Partial<BatchReviewVerdict> = {}): BatchReviewVerdict {
  return {
    version: 1,
    batchId: "a+b",
    status: "pass",
    reason: "no cross-item defect found",
    interaction: { present: true, reasons: [], checked: [], windows: [], pairs: [], contracts: [] },
    reviewedItems: ["a", "b"],
    findings: [],
    rejected: [],
    consequence: { allowMerge: true, allowNextBatch: true, reopen: [], backlog: [], hypothesis: [] },
    budget: { bytes: 0, maxBytes: 0, truncated: false, dropped: [] },
    cost: { costUsd: 0, calls: 0 },
    cache: { hit: false },
    scope: { hash: "", bytes: 0, truncated: false, dropped: [], specialists: [], uncheckedDomains: [] },
    elapsedMs: 0,
    ruleVersion: "1.0.0",
    ...overrides,
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("auto-merge on an APPROVED verdict", () => {
  it("merges two consecutive APPROVED verdicts serially, in verdict order", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")

    recordReview(root, "a")
    const first = await applyVerdict({ root, id: "a", verdict: "APPROVED" })
    expect(first.outcome).toBe("merged")
    expect(first.merged).toEqual(["a"])
    expect(readFeatureStatus(root, "a")).toBe("merged")
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(existsSync(a)).toBe(false)

    // The second verdict is recorded only after the first merge landed, exactly
    // like a reviewer that finishes later in the same batch.
    recordReview(root, "b")
    const second = await applyVerdict({ root, id: "b", verdict: "APPROVED" })
    expect(second.outcome).toBe("merged")
    expect(second.merged).toEqual(["b"])
    expect(readFeatureStatus(root, "b")).toBe("merged")
    expect(existsSync(path.join(root, "b.txt"))).toBe(true)
    expect(existsSync(b)).toBe(false)

    // Trunk history is linear and carries each item once, in verdict order.
    const tasks = trunkSubjects(root).filter((subject) => subject.startsWith("task("))
    expect(tasks).toEqual(["task(b): apply roadmap stage", "task(a): apply roadmap stage"])
    expect(readPending(root)).toEqual([])
  })

  it("never merges two items concurrently: simultaneous approvals both land once", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")

    const [ra, rb] = await Promise.all([
      applyVerdict({ root, id: "a", verdict: "APPROVED" }),
      applyVerdict({ root, id: "b", verdict: "APPROVED" }),
    ])

    expect(ra.outcome).toBe("merged")
    expect(rb.outcome).toBe("merged")
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(existsSync(path.join(root, "b.txt"))).toBe(true)
    expect(readFeatureStatus(root, "a")).toBe("merged")
    expect(readFeatureStatus(root, "b")).toBe("merged")

    // One drain owns the queue; the other waits and finds the work done. No
    // branch is merged twice and the queue is empty afterwards.
    const tasks = trunkSubjects(root).filter((subject) => subject.startsWith("task("))
    expect(tasks).toHaveLength(2)
    expect(new Set(tasks)).toEqual(new Set(["task(a): apply roadmap stage", "task(b): apply roadmap stage"]))
    expect(readPending(root)).toEqual([])
  })

  it("drains a pre-filled queue in ROADMAP order, not approval order", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    const c = await startItem(root, "c")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    writeFileSync(path.join(c, "c.txt"), "c\n")
    recordReview(root, "a")
    recordReview(root, "b")
    recordReview(root, "c")
    expect(enqueuePending(root, "b").ok).toBe(true)
    expect(enqueuePending(root, "a").ok).toBe(true)
    expect(enqueuePending(root, "c").ok).toBe(true)
    expect(enqueuePending(root, "a")).toMatchObject({ ok: true, added: false })
    expect(readPending(root)).toEqual(["b", "a", "c"])

    const result = await drainPending({ root })

    expect(result.ok).toBe(true)
    // Approval order (b, a, c) must not decide the rebase order: the batch is
    // merged in roadmap order so the verified stack is reproducible.
    expect(result.merged).toEqual(["a", "b", "c"])
    const tasks = trunkSubjects(root).filter((subject) => subject.startsWith("task("))
    expect(tasks).toEqual([
      "task(c): apply roadmap stage",
      "task(b): apply roadmap stage",
      "task(a): apply roadmap stage",
    ])
    expect(readPending(root)).toEqual([])
  })

  it("drain:false enqueues only; the harness turn boundary drains (ADR-027)", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    recordReview(root, "a")

    // Inside a roadmap run the reviewer records the verdict and enqueues, but
    // does NOT own the merge: the harness turn boundary drains. This is what
    // makes a reviewer cancellation unable to orphan a merge.
    const queued = await applyVerdict({ root, id: "a", verdict: "APPROVED", drain: false })
    expect(queued).toMatchObject({ ok: true, outcome: "queued", merged: [] })
    expect(readPending(root)).toEqual(["a"])
    expect(readFeatureStatus(root, "a")).toBe("in_review")
    expect(existsSync(path.join(root, "a.txt"))).toBe(false)

    // The harness step drains the durable queue and lands exactly the reviewed tree.
    const drained = await drainPending({ root })
    expect(drained.ok).toBe(true)
    expect(drained.merged).toEqual(["a"])
    expect(readFeatureStatus(root, "a")).toBe("merged")
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(readPending(root)).toEqual([])
  })

  it("the drain runs the cross-item batch-review gate before merging (ADR-027)", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")
    expect(enqueuePending(root, "a").ok).toBe(true)
    expect(enqueuePending(root, "b").ok).toBe(true)

    // The boundary drain now carries the gate the inline drain used. Prove the
    // drain invokes it over the WHOLE pending batch and honours a block.
    const seen: string[][] = []
    const blocking: BatchReviewGate = async ({ items }) => {
      seen.push(items.map((item) => item.id))
      return verdict({
        status: "blocked",
        consequence: { allowMerge: false, allowNextBatch: false, reopen: ["a"], backlog: [], hypothesis: [] },
      })
    }
    const result = await drainPending({ root, batchReview: blocking })
    expect(seen).toEqual([["a", "b"]])
    expect(result.ok).toBe(false)
    expect(result.merged).toEqual([])
    // A blocking verdict keeps the trunk clean: neither item merged.
    expect(readFeatureStatus(root, "a")).not.toBe("merged")
    expect(readFeatureStatus(root, "b")).not.toBe("merged")
    expect(existsSync(path.join(root, "a.txt"))).toBe(false)
    expect(existsSync(path.join(root, "b.txt"))).toBe(false)
  })

  it("runs merge-gate inside the merge and stops at merged, not done (completion-audit is the final gate)", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    recordReview(root, "a")

    const result = await applyVerdict({ root, id: "a", verdict: "APPROVED" })
    expect(result.outcome).toBe("merged")

    const artifact = JSON.parse(readFileSync(mergeArtifactPath(root, "a"), "utf8"))
    const checks = artifact.merge.checks as { name: string; ok: boolean }[]
    expect(checks.length).toBeGreaterThan(0)
    expect(checks.every((check) => check.ok)).toBe(true)
    expect(checks.map((check) => check.name)).toContain("branch-in-trunk-history")

    // Completion audit is the only thing that may promote the item: the auto-merge
    // stops at `merged`.
    expect(readFeatureStatus(root, "a")).toBe("merged")

    // A successful merge is a report line, not a conductor event.
    const digest = digestEvents(root, takeMergeEvents(root))
    expect(digest.merged).toEqual(["a"])
    expect(digest.text).toBe("")
  })
})

describe("rejected and stale verdicts", () => {
  it("REJECTED enqueues nothing and does not merge", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    recordReview(root, "a", {
      verdict: "REJECTED",
      ac: [{ id: "AC1", status: "fail", evidence: "a.txt is never written" }],
    })

    const result = await applyVerdict({
      root,
      id: "a",
      verdict: "REJECTED",
      findings: ["AC AC1: a.txt is never written"],
    })

    expect(result.outcome).toBe("rejected")
    expect(result.merged).toEqual([])
    expect(readPending(root)).toEqual([])
    expect(existsSync(path.join(root, "a.txt"))).toBe(false)
    expect(readFeatureStatus(root, "a")).toBe("in_review")
    expect(existsSync(a)).toBe(true)

    // The findings are durable so the conductor can resume the SAME worker.
    const events = takeMergeEvents(root)
    const rejected = events.find((event) => event.kind === "rejected")
    expect(rejected && rejected.kind === "rejected" ? rejected.findings : []).toEqual([
      "AC AC1: a.txt is never written",
    ])
  })

  it("refuses an APPROVED request when the verdict is REJECTED: nothing merges", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    recordReview(root, "a", {
      verdict: "REJECTED",
      ac: [{ id: "AC1", status: "fail", evidence: "must not merge" }],
    })

    const result = await applyVerdict({ root, id: "a", verdict: "APPROVED" })

    expect(result.outcome).toBe("rejected")
    expect(result.error).toContain("not APPROVED")
    expect(readPending(root)).toEqual([])
    expect(existsSync(path.join(root, "a.txt"))).toBe(false)
  })

  it("rejects a stale verdict, requires re-review, and does not block the queue", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    // The tree changes AFTER the verdict: the reviewer approved other code.
    writeFileSync(path.join(a, "a.txt"), "changed after review\n")

    const stale = await applyVerdict({ root, id: "a", verdict: "APPROVED" })
    expect(stale.outcome).toBe("stale")
    expect(stale.error).toContain("stale review")
    expect(readFeatureStatus(root, "a")).toBe("in_review")
    expect(existsSync(a)).toBe(true)
    expect(readPending(root)).toEqual([])

    // A fresh verdict for the current tree merges; the item is not poisoned.
    recordReview(root, "a")
    const reReviewed = await applyVerdict({ root, id: "a", verdict: "APPROVED" })
    expect(reReviewed.outcome).toBe("merged")
    expect(readFileSync(path.join(root, "a.txt"), "utf8")).toBe("changed after review\n")

    // A stale item that is already queued is rejected in place and the item
    // behind it still merges: staleness has no trunk effect.
    recordReview(root, "b")
    enqueuePending(root, "b")
    writeFileSync(path.join(b, "b.txt"), "changed while queued\n")
    const drained = await drainPending({ root })
    expect(drained.rejected.map((event) => event.id)).toEqual(["b"])
    expect(drained.rejected[0]?.kind).toBe("stale")
    expect(drained.merged).toEqual([])
    expect(readFeatureStatus(root, "b")).toBe("in_review")
    expect(existsSync(path.join(root, "b.txt"))).toBe(false)
  })

  it("recordRejection drops a stranded queue entry", async () => {
    const root = tmpRepo()
    await startItem(root, "a")
    enqueuePending(root, "a")
    expect(readPending(root)).toEqual(["a"])

    recordRejection({ root, id: "a", findings: ["fix it"] })

    expect(readPending(root)).toEqual([])
  })
})

describe("conflicts", () => {
  it("stops the queue, keeps the worktree, lists the files and never force-merges", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "README.md"), "from a\n")
    writeFileSync(path.join(b, "README.md"), "from b\n")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")

    const first = await applyVerdict({ root, id: "a", verdict: "APPROVED" })
    expect(first.outcome).toBe("merged")
    expect(readFileSync(path.join(root, "README.md"), "utf8")).toBe("from a\n")

    // b was reviewed against the old trunk; its rebase onto a's merge conflicts.
    const second = await applyVerdict({ root, id: "b", verdict: "APPROVED" })
    expect(second.outcome).toBe("stopped")
    expect(second.reason).toBe("conflict")
    expect(second.conflicts).toContain("README.md")
    expect(second.error).toContain("README.md")

    // The worktree and branch survive for the operator; the trunk keeps a's
    // content. Nothing was force-merged.
    expect(existsSync(b)).toBe(true)
    expect(Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/b"], { cwd: root }).exitCode).toBe(0)
    expect(readFileSync(path.join(root, "README.md"), "utf8")).toBe("from a\n")
    expect(readFeatureStatus(root, "b")).toBe("in_review")
    expect(readPending(root)).toEqual([])

    // The conductor gets an actionable event with the conflicted files.
    const events = takeMergeEvents(root)
    const stopped = events.find((event) => event.kind === "stopped")
    expect(stopped && stopped.kind === "stopped" ? stopped.conflicts : []).toContain("README.md")
    const digest = digestEvents(root, events)
    expect(digest.text).toContain("conflict")
    expect(digest.text).toContain("README.md")
    expect(digest.merged).toEqual(["a"])
  })

  it("classifies merge failures without inventing a force-merge path", () => {
    expect(mergeStopReason("rebase failed: CONFLICT (content): README.md", ["README.md"])).toBe("conflict")
    expect(mergeStopReason("audit diff gate failed (exit 1)", [])).toBe("audit")
    expect(mergeStopReason("verify command \"bun run test\" exited 1", [])).toBe("verify")
    expect(mergeStopReason("the worktree is locked", [])).toBe("blocked")
  })
})

describe("batched drain through the verified stack", () => {
  it("merges the green prefix, isolates the failing item as FAIL with proof, and keeps the rest", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    const c = await startItem(root, "c")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    // b never creates b.txt, so its OWN verify directive fails on the stack.
    writeFileSync(path.join(b, "bad.txt"), "broken\n")
    writeFileSync(path.join(c, "c.txt"), "c\n")
    recordReview(root, "a")
    recordReview(root, "b")
    recordReview(root, "c")
    expect(enqueuePending(root, "a").ok).toBe(true)
    expect(enqueuePending(root, "b").ok).toBe(true)
    expect(enqueuePending(root, "c").ok).toBe(true)

    const result = await drainPending({ root })

    expect(result.ok).toBe(false)
    expect(result.merged).toEqual(["a", "c"])
    expect(result.failed.map((item) => item.id)).toEqual(["b"])
    expect(result.failed[0]?.report).toContain("FAIL b")
    // The queue is drained: the merged and isolated items left it in place.
    expect(readPending(root)).toEqual([])
    expect(readFeatureStatus(root, "a")).toBe("merged")
    expect(readFeatureStatus(root, "c")).toBe("merged")
    expect(readFeatureStatus(root, "b")).toBe("in_review")
    expect(existsSync(path.join(root, "bad.txt"))).toBe(false)

    // The conductor receives the verifier output, not a bare status.
    const events = takeMergeEvents(root)
    const isolated = events.find((event) => event.kind === "verify-failed")
    expect(isolated && isolated.kind === "verify-failed" ? isolated.output : "").toContain("test -f b.txt")
    const digest = digestEvents(root, events)
    expect(digest.merged).toEqual(["a", "c"])
    expect(digest.text).toContain('The merge queue isolated "b"')
    expect(digest.text).toContain("FAIL b")
  })

  it("runs completion-audit after the queue drains, over EVERY merge it landed", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    const b = await startItem(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")
    expect(enqueuePending(root, "a").ok).toBe(true)
    expect(enqueuePending(root, "b").ok).toBe(true)

    const audits: { merged: string[]; pending: string[] }[] = []
    const result = await drainPending({
      root,
      sessionID: "audit-session",
      audit: async ({ root: audited }) => {
        // The audit sees the drained queue and BOTH merges, not just the last.
        const roadmap = JSON.parse(readFileSync(path.join(audited, "docs", "roadmap.json"), "utf8"))
        audits.push({
          pending: readPending(audited),
          merged: roadmap.features.filter((feature: { status: string }) => feature.status === "merged").map((feature: { id: string }) => feature.id),
        })
        return { ran: true, pending: false, text: "COMPLETION AUDIT PASS: a, b" }
      },
    })

    expect(result.ok).toBe(true)
    expect(audits).toHaveLength(1)
    expect(audits[0]?.pending).toEqual([])
    expect(audits[0]?.merged).toEqual(["a", "b"])
    expect(result.audit).toContain("COMPLETION AUDIT PASS")

    // The audit verdict is a durable event the conductor reads once.
    const events = takeMergeEvents(root)
    expect(events.some((event) => event.kind === "audit")).toBe(true)
    expect(digestEvents(root, events).text).toContain("COMPLETION AUDIT PASS")
  })

  it("does not run completion-audit for a bare drain without a session", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    recordReview(root, "a")
    expect(enqueuePending(root, "a").ok).toBe(true)

    let audits = 0
    const result = await drainPending({ root, audit: async () => { audits++; return { ran: false, pending: false, text: "should not run" } } })

    expect(result.ok).toBe(true)
    expect(result.audit).toBeUndefined()
    expect(audits).toBe(0)
    expect(takeMergeEvents(root).some((event) => event.kind === "audit")).toBe(false)
  })
})

describe("evidence-chain gate before auto-merge", () => {
  it("refuses an APPROVED verdict with no passing acceptance criterion", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    stageRawReview(
      root,
      "a",
      reviewFor(root, "a", { ac: [{ id: "AC1", status: "n/a", evidence: "not checked by anyone" }] }),
    )

    const result = await applyVerdict({ root, id: "a", verdict: "APPROVED" })

    expect(result.outcome).toBe("rejected")
    expect(result.error).toContain("no acceptance criterion is marked pass")
    expect(existsSync(path.join(root, "a.txt"))).toBe(false)
    expect(readFeatureStatus(root, "a")).toBe("in_review")
    expect(readPending(root)).toEqual([])
  })

  it("refuses an empty AC list before anything is queued", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    stageRawReview(root, "a", reviewFor(root, "a", { ac: [] }))

    const result = await applyVerdict({ root, id: "a", verdict: "APPROVED" })

    expect(result.outcome).toBe("rejected")
    expect(result.error).toContain("no acceptance criteria")
    expect(readPending(root)).toEqual([])
    expect(existsSync(path.join(root, "a.txt"))).toBe(false)
  })

  it("refuses a self-review staged outside the tool", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    const same = { agent: "reviewer", model: "vendor-a/model-a" }
    stageRawReview(root, "a", reviewFor(root, "a", { reviewer: same, author: same }))

    const result = await applyVerdict({ root, id: "a", verdict: "APPROVED" })

    expect(result.outcome).toBe("rejected")
    expect(result.error).toContain("self-review refused")
    expect(existsSync(path.join(root, "a.txt"))).toBe(false)
  })

  it("refuses a missing required domain check and merges only a complete chain", async () => {
    const root = tmpRepo()
    const a = await startItem(root, "a")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    // A dependency manifest changes: deps + architect_signoff are required.
    writeFileSync(path.join(a, "package.json"), JSON.stringify({ name: "a" }) + "\n")
    stageRawReview(root, "a", reviewFor(root, "a"))

    const refused = await applyVerdict({ root, id: "a", verdict: "APPROVED" })
    expect(refused.outcome).toBe("rejected")
    expect(refused.error).toContain("incomplete evidence chain")
    expect(refused.error).toContain("deps")
    expect(existsSync(path.join(root, "package.json"))).toBe(false)
    expect(readFeatureStatus(root, "a")).toBe("in_review")

    const complete: DomainCheck[] = [
      { id: "deps", status: "pass", evidence: "the manifest adds no runtime dependency" },
      {
        id: "architect_signoff",
        status: "pass",
        evidence: "alternatives: reuse the existing table; rollback: revert this commit",
      },
    ]
    stageRawReview(root, "a", reviewFor(root, "a", { checks: complete }))

    const merged = await applyVerdict({ root, id: "a", verdict: "APPROVED" })
    expect(merged.outcome).toBe("merged")
    expect(existsSync(path.join(root, "package.json"))).toBe(true)
    expect(readFeatureStatus(root, "a")).toBe("merged")
  })
})

describe("trunk drift stop (ADR-018)", () => {
  it("names the trunk as the cause and flags an identical retry as a repeat", async () => {
    const root = tmpRepo()
    const directory = await startItem(root, "a")
    writeFileSync(path.join(directory, "a.txt"), "a\n")
    recordReview(root, "a")

    const lease = await WorkspaceLease.acquire({ root, sessionID: "drift-test" })
    try {
      // A foreign writer commits into the trunk after the lease baseline.
      writeFileSync(path.join(root, "foreign.txt"), "foreign\n")
      git(root, "add", "foreign.txt")
      git(root, "commit", "-qm", "foreign writer")

      expect(enqueuePending(root, "a").ok).toBe(true)
      const first = await drainPending({ root, waitMs: 1_000 })

      expect(first.stopped?.reason).toBe("drift")
      // ADR-026: drift is a deterministic stop — it repeats from the FIRST attempt,
      // because a merge retry cannot fix a trunk that moved.
      expect(first.stopped?.repeat ?? false).toBe(true)
      expect(first.merged).toEqual([])
      // The blocker is the trunk: the worktree, the branch and the verdict stay.
      expect(existsSync(directory)).toBe(true)
      expect(readFeatureStatus(root, "a")).toBe("in_review")

      const firstDigest = digestEvents(root, takeMergeEvents(root))
      expect(firstDigest.text).toContain("TRUNK, not in the worktree")
      expect(firstDigest.text).toContain("foreign.txt")
      expect(firstDigest.text).toContain("deterministic stop")
      expect(firstDigest.text).not.toContain("Resolve the blocker above inside the worktree")
      expect(firstDigest.text).not.toContain("re-run the reviewer only if")

      // The conductor retries the same approval. The blocker is unchanged and the
      // harness already escalated once instead of looping.
      expect(enqueuePending(root, "a").ok).toBe(true)
      const second = await drainPending({ root, waitMs: 1_000 })
      expect(second.stopped?.reason).toBe("drift")
      expect(second.stopped?.repeat).toBe(true)

      const secondDigest = digestEvents(root, takeMergeEvents(root))
      expect(secondDigest.text).toContain("escalated this once")
    } finally {
      await lease.release()
    }
  })
})
