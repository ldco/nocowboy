import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  archiveTerminalFeatures,
  markFeatureDone,
  markFeatureInReview,
  markFeatureMerged,
  mergeRoadmaps,
  migrateStatusModel,
  normalizeUnreviewedDone,
  readRoadmapMerged,
  reopenFeatures,
  attachRemediation,
  markEscalatedInRoadmap,
  settleReviews,
  batchEvidenceGate,
  batchEvidencePassed,
  recordBatchVerdict,
  requeueFeature,
} from "@/nocowboy/roadmap/archive"
import { MERGE_ARTIFACT_VERSION, writeMergeArtifact, type MergeArtifact } from "@/nocowboy/roadmap/merge-artifact"
import { escalatedAtOf, escalationPendingOf } from "@/nocowboy/roadmap/remediation"
import { currentBootId } from "@/nocowboy/workspace/file-lock"
import { checkBacklogProvenance } from "../../../../scripts/backlog-provenance"

const roots: string[] = []

function tmpProject(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-archive-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs", "backlog", "working"), { recursive: true })
  return root
}

function writeJSON(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n")
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  return new TextDecoder().decode(result.stdout).trim()
}

/** A project with a real git HEAD — the status writer needs one to verify proofs. */
function tmpGitProject(features: unknown[]): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-archive-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs", "backlog", "working"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0" }], features }, null, 2) + "\n",
  )
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

/** A complete v2 proof: review + verify + merge, all on the current tree. */
function fullProof(root: string, id: string): MergeArtifact {
  const head = git(root, "rev-parse", "HEAD")
  const tree = git(root, "rev-parse", "HEAD^{tree}")
  return {
    version: MERGE_ARTIFACT_VERSION,
    feature: id,
    review: {
      verdict: "APPROVED",
      reviewer: { agent: "reviewer", model: "vendor-b/model" },
      author: { agent: "worker", model: "vendor-a/model" },
      reviewed_tree: tree,
      ac: [{ id: "AC1", status: "pass", evidence: "covered by the stage tests" }],
      checks: [],
      at: "2026-11-04T00:00:00.000Z",
    },
    verify: {
      tree,
      commands: [{ cmd: "true", exit: 0, duration_ms: 1 }],
      at: "2026-11-04T00:00:00.000Z",
      source: "finish",
    },
    merge: {
      branch: `task/${id}`,
      merged_sha: head,
      head,
      tree,
      at: "2026-11-04T00:00:00.000Z",
      checks: [
        { name: "head-is-branch-tip", ok: true },
        { name: "branch-in-trunk-history", ok: true },
        { name: "tree-matches-branch", ok: true },
        { name: "trunk-clean-after-merge", ok: true },
      ],
    },
  }
}

/** Record the complete proof the writer requires for a `merged` transition. */
function recordProof(root: string, id: string): string {
  const artifact = fullProof(root, id)
  const written = writeMergeArtifact(root, artifact)
  if (!written.ok) throw new Error(written.error)
  return artifact.merge.merged_sha
}

function readJSON(file: string): any {
  return JSON.parse(readFileSync(file, "utf-8"))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("mergeRoadmaps", () => {
  it("puts active first, then history, without duplicate ids", () => {
    const merged = mergeRoadmaps(
      { versions: [{ tag: "v1.0.0" }], features: [{ id: "a", title: "A", status: "planned" }] },
      { versions: [{ tag: "v0.9.0" }, { tag: "v1.0.0" }], features: [{ id: "a", title: "A old", status: "done" }, { id: "b", title: "B", status: "done" }] },
    )
    expect(merged.features?.map((feature) => feature.id)).toEqual(["a", "b"])
    expect(merged.versions?.map((version) => version.tag)).toEqual(["v1.0.0", "v0.9.0"])
  })
})

describe("review lifecycle", () => {
  it("moves an item to in_review idempotently and only the audit completes it", () => {
    const root = tmpGitProject([
      { id: "a", title: "A", status: "planned", verify: [{ type: "file", path: "docs/roadmap.json" }] },
      { id: "b", title: "B", status: "planned" },
    ])

    const first = markFeatureInReview(root, "a", "2026-11-04T00:00:00.000Z")
    expect(first.ok).toBe(true)
    expect(first.changed).toBe(true)
    const again = markFeatureInReview(root, "a", "2026-11-05T00:00:00.000Z")
    expect(again.changed).toBe(false)

    let feature = readJSON(path.join(root, "docs", "roadmap.json")).features.find((f: any) => f.id === "a")
    expect(feature.status).toBe("in_review")
    expect(feature.review.started_at).toBe("2026-11-04T00:00:00.000Z")
    expect(feature.review.attempts).toBe(1)

    recordProof(root, "a")
    const merged = markFeatureMerged(root, "a", "2026-11-04T00:30:00.000Z")
    expect(merged.ok).toBe(true)
    expect(merged.changed).toBe(true)
    feature = readJSON(path.join(root, "docs", "roadmap.json")).features.find((f: any) => f.id === "a")
    expect(feature.status).toBe("merged")
    expect(feature.review.merged_at).toBe("2026-11-04T00:30:00.000Z")

    const passed = settleReviews(root, { ok: true, at: "2026-11-04T01:00:00.000Z", head: "abc" })
    expect(passed.promoted).toEqual(["a"])
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features.map((f: any) => f.id)).toEqual(["b"])
    feature = readJSON(path.join(root, "docs", "roadmap-finished.json")).features.find((f: any) => f.id === "a")
    expect(feature.status).toBe("done")
    expect(feature.review.audit).toMatchObject({ ok: true, head: "abc" })
    expect(feature.review.completed_at).toBe("2026-11-04T01:00:00.000Z")
  })

  it("never promotes a merged item that has no verify directive", () => {
    // `done` claims the proof ran. A row with an empty verify[] has no proof to
    // run, so a whole-sweep PASS must report it as skipped instead of turning
    // "never checked" into "verified".
    const root = tmpGitProject([{ id: "unproven", title: "Unproven", status: "planned" }])
    markFeatureInReview(root, "unproven", "2026-11-04T00:00:00.000Z")
    recordProof(root, "unproven")
    expect(markFeatureMerged(root, "unproven", "2026-11-04T00:30:00.000Z").ok).toBe(true)

    const passed = settleReviews(root, { ok: true, at: "2026-11-04T01:00:00.000Z", head: "abc" })

    expect(passed.ok).toBe(true)
    expect(passed.promoted).toEqual([])
    expect(passed.skipped).toEqual(["unproven"])
    expect(passed.warnings.join("\n")).toContain("without a verify directive")
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features.find((f: any) => f.id === "unproven")
    expect(feature.status).toBe("merged")
  })

  it("refuses a direct done write without a merge-audit artifact", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "planned" }],
    })

    const marked = markFeatureDone(root, "a")
    expect(marked.ok).toBe(false)
    expect(marked.error).toContain("complete proof")
    // The status writer refused before touching the roadmap: a status-only
    // write cannot claim a merge that never landed.
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features[0].status).toBe("planned")
  })

  it("sends a done write to merged when a merge-audit artifact proves the merge", () => {
    const root = tmpGitProject([{ id: "a", title: "A", status: "planned" }])
    recordProof(root, "a")

    const marked = markFeatureDone(root, "a")
    expect(marked.ok).toBe(true)
    expect(marked.deferred).toBe(true)
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features[0].status).toBe("merged")
  })

  it("normalizes a hand-edited done without a passing audit", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [
        { id: "a", title: "A", status: "done" },
        { id: "b", title: "B", status: "done", review: { started_at: "x", audit: { ok: true, at: "x" } } },
      ],
    })

    const normalized = normalizeUnreviewedDone(root, "2026-11-04T00:00:00.000Z")
    expect(normalized.ok).toBe(true)
    expect(normalized.corrected).toEqual(["a"])
    const features = readJSON(path.join(root, "docs", "roadmap.json")).features
    expect(features.find((f: any) => f.id === "a").status).toBe("merged")
    expect(features.find((f: any) => f.id === "a").review.started_at).toBe("2026-11-04T00:00:00.000Z")
    // Already audited work is not re-opened.
    expect(features.find((f: any) => f.id === "b").status).toBe("done")
    expect(normalized.warnings.join("\n")).toContain('"a" was done without a passing audit')
  })

  it("records the merge commit and backfills it without rewriting timestamps", () => {
    const root = tmpGitProject([{ id: "a", title: "A", status: "planned" }])
    recordProof(root, "a")

    const head = recordProof(root, "a")
    const merged = markFeatureMerged(root, "a", "2026-11-04T00:30:00.000Z", head)
    expect(merged.changed).toBe(true)
    // A backfill may only name a commit the proof actually certifies.
    const refused = markFeatureMerged(root, "a", undefined, "abc123")
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain("no complete merge proof")
    const backfilled = markFeatureMerged(root, "a", undefined, head)
    expect(backfilled.ok).toBe(true)
    expect(backfilled.changed).toBe(false)

    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(feature.review.merged_sha).toBe(head)
    expect(feature.review.merged_at).toBe("2026-11-04T00:30:00.000Z")
    expect(markFeatureMerged(root, "a", undefined, head).changed).toBe(false)
  })

  it("refuses to promote a merged item whose commit proof is rejected", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "merged", review: { started_at: "2026-11-04T00:00:00.000Z" } }],
    })

    const settled = settleReviews(root, { ok: true, at: "2026-11-04T01:00:00.000Z", head: "abc" }, { reject: ["a"] })
    expect(settled.promoted).toEqual([])
    expect(settled.returned).toEqual(["a"])
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    // A false merge (the commit is not in the trunk) is real work again: it
    // re-enters the queue as `planned`, never as a worktree-less in_progress.
    expect(feature.status).toBe("planned")
    expect(feature.notes).toContain("Merge proof failed")
  })

  it("records a failing audit and returns the item to in_progress", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "merged", review: { started_at: "2026-11-04T00:00:00.000Z" } }],
    })

    const failed = settleReviews(root, {
      ok: false,
      at: "2026-11-04T01:00:00.000Z",
      head: "dead",
      error: "boom",
    })
    expect(failed.returned).toEqual(["a"])
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    // Rework, not a fresh start: the code is in the trunk, so the row stays
    // merged and the pool (not the audit) decides when a worktree opens.
    expect(feature.status).toBe("merged")
    expect(feature.review.failed_at).toBe("2026-11-04T01:00:00.000Z")
    expect(feature.review.audit).toMatchObject({ ok: false, head: "dead", error: "boom" })
    expect(feature.notes).toContain("Completion audit FAILED")
  })
})

describe("archiveTerminalFeatures", () => {
  it("creates the finished archive on demand when nothing is terminal yet", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0", description: "one" }],
      features: [{ id: "a", title: "A", status: "planned", version: "v1.0.0" }],
    })

    const result = archiveTerminalFeatures(root, { create: true })
    expect(result.ok).toBe(true)
    expect(result.moved).toBe(0)
    const finished = readJSON(path.join(root, "docs", "roadmap-finished.json"))
    expect(finished.features).toEqual([])
    expect(finished.versions.map((v: any) => v.tag)).toEqual(["v1.0.0"])
    // The active plan is untouched when nothing moved.
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features[0].status).toBe("planned")
  })

  it("moves done/abandoned out of the active roadmap and finishes their backlog files", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0", description: "one" }],
      features: [
        { id: "done-a", title: "Done A", status: "done", source: "docs/backlog/working/done-a.md" },
        { id: "plan-b", title: "Plan B", status: "planned" },
        { id: "gone-c", title: "Gone C", status: "abandoned", source: "docs/backlog/working/gone-c.md" },
      ],
    })
    writeJSON(path.join(root, "docs", "roadmap-finished.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "old-d", title: "Old D", status: "done" }],
    })
    writeFileSync(path.join(root, "docs", "backlog", "working", "done-a.md"), "# Done A\n")
    writeFileSync(path.join(root, "docs", "backlog", "working", "gone-c.md"), "# Gone C\n")

    const result = archiveTerminalFeatures(root)
    expect(result.ok).toBe(true)
    expect(result.moved).toBe(2)
    expect(result.backlogFilesMoved).toBe(2)

    const active = readJSON(path.join(root, "docs", "roadmap.json"))
    expect(active.features.map((feature: any) => feature.id)).toEqual(["plan-b"])

    const finished = readJSON(path.join(root, "docs", "roadmap-finished.json"))
    expect(finished.features.map((feature: any) => feature.id)).toEqual(["old-d", "done-a", "gone-c"])
    expect(finished.features.find((feature: any) => feature.id === "done-a").source).toBe("docs/backlog/finished/done-a.md")

    expect(readdirSync(path.join(root, "docs", "backlog", "working"))).toEqual([])
    expect(readdirSync(path.join(root, "docs", "backlog", "finished")).sort()).toEqual(["done-a.md", "gone-c.md"])
    expect(existsSync(path.join(root, "docs", "backlog", "finished", "done-a.md"))).toBe(true)
  })

  it("keeps the release folder when finishing a backlog file", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.8.6" }],
      features: [{ id: "dev-mode", title: "Dev mode", status: "done", source: "docs/backlog/working/1.8.6/dev-mode.md" }],
    })
    const from = path.join(root, "docs", "backlog", "working", "1.8.6", "dev-mode.md")
    mkdirSync(path.dirname(from), { recursive: true })
    writeFileSync(from, "# Dev mode\n")

    const result = archiveTerminalFeatures(root)
    expect(result.backlogFilesMoved).toBe(1)
    expect(existsSync(path.join(root, "docs", "backlog", "finished", "1.8.6", "dev-mode.md"))).toBe(true)
    // Move, not copy: the ticket is no longer in working/, and its emptied
    // release folder is pruned so the archive does not look duplicated.
    expect(existsSync(from)).toBe(false)
    expect(existsSync(path.dirname(from))).toBe(false)

    const finished = readJSON(path.join(root, "docs", "roadmap-finished.json"))
    expect(finished.features[0].source).toBe("docs/backlog/finished/1.8.6/dev-mode.md")
  })

  it("is idempotent and merges both files for readers", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "done-a", title: "Done A", status: "done" }],
    })
    const first = archiveTerminalFeatures(root)
    expect(first.moved).toBe(1)
    const second = archiveTerminalFeatures(root)
    expect(second.ok).toBe(true)
    expect(second.moved).toBe(0)

    const merged = readRoadmapMerged(root)
    expect(merged.data?.features?.map((feature) => feature.id)).toEqual(["done-a"])
    const active = readJSON(path.join(root, "docs", "roadmap.json"))
    expect(active.features).toEqual([])
  })

  it("warns instead of silently dropping a duplicate id", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "done", notes: "active copy" }],
    })
    writeJSON(path.join(root, "docs", "roadmap-finished.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "done", notes: "history copy" }],
    })

    const result = archiveTerminalFeatures(root)
    expect(result.ok).toBe(true)
    expect(result.warnings.join("\n")).toContain('duplicate id "a"')
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features).toEqual([])
    const kept = readJSON(path.join(root, "docs", "roadmap-finished.json")).features.filter((f: any) => f.id === "a")
    expect(kept).toHaveLength(1)
  })

  it("fails with a readable message when the active roadmap is missing", () => {
    const root = tmpProject()
    const result = archiveTerminalFeatures(root)
    expect(result.ok).toBe(false)
    expect(result.error).toContain("docs/roadmap.json")
  })
})

describe("audit remediation", () => {
  const plan: import("@/nocowboy/roadmap/remediation").RemediationPlan = {
    kind: "machine",
    reason: "FAIL a",
    why: "test-failure",
    failed: [{ type: "cmd", target: "pnpm test" }],
    agents: ["worker", "reviewer"],
    epic: false,
  }

  it("re-opens a failed done feature in_progress with the repair plan attached", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "b", title: "B", status: "planned" }],
    })
    writeJSON(path.join(root, "docs", "roadmap-finished.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "done" }],
    })

    const reopened = reopenFeatures(root, ["a"], "FAIL a", "2026-11-06T00:00:00.000Z", new Map([["a", plan]])) 
    expect(reopened.reopened).toEqual(["a"])
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features.find((item: any) => item.id === "a")
    expect(feature.status).toBe("in_progress")
    expect(feature.review).toBeUndefined()
    expect(feature.remediation.attempts).toBe(1)
    expect(feature.remediation.agents).toEqual(["worker", "reviewer"])
    expect(feature.remediation.failed[0].target).toBe("pnpm test")
  })

  it("increments attempts on the active feature and blocks after three", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "in_progress", remediation: { attempts: 1 } }],
    })
    const map = new Map([["a", plan]])
    expect(attachRemediation(root, ["a"], map, "2026-11-06T00:00:00.000Z").updated).toEqual(["a"])
    let feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(feature.remediation.attempts).toBe(2)
    expect(feature.status).toBe("in_progress")

    expect(attachRemediation(root, ["a"], map, "2026-11-06T01:00:00.000Z").updated).toEqual(["a"])
    feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(feature.remediation.attempts).toBe(3)
    expect(feature.status).toBe("blocked")
    expect(feature.notes).toContain("escalated (P1)")
    expect(escalationPendingOf(feature)).toEqual({
      kind: "machine",
      severity: "P1",
      at: "2026-11-06T01:00:00.000Z",
      attempts: 3,
    })
  })

  it("blocks a human cause on the first attach and marks it P0", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "in_progress" }],
    })
    const human: import("@/nocowboy/roadmap/remediation").RemediationPlan = {
      kind: "human",
      reason: "the deploy token is not available to the harness",
      why: "test-failure",
      failed: [{ type: "cmd", target: "pnpm deploy" }],
      agents: [],
      epic: false,
    }
    expect(attachRemediation(root, ["a"], new Map([["a", human]]), "2026-11-06T00:00:00.000Z").updated).toEqual(["a"])
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(feature.status).toBe("blocked")
    expect(feature.remediation.attempts).toBe(1)
    expect(escalationPendingOf(feature)?.severity).toBe("P0")
    expect(escalationPendingOf(feature)?.kind).toBe("human")
  })

  it("never marks the same escalation twice, and a stamp closes it", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "in_progress", remediation: { attempts: 2 } }],
    })
    const map = new Map([["a", plan]])
    attachRemediation(root, ["a"], map, "2026-11-06T00:00:00.000Z")
    let feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    const pending = escalationPendingOf(feature)
    expect(pending?.severity).toBe("P1")

    // A second attach at a new time must not replace the pending marker.
    attachRemediation(root, ["a"], map, "2026-11-06T02:00:00.000Z")
    feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(escalationPendingOf(feature)).toEqual(pending)

    // Stamping it (what audit.ts does after the tool call) clears the marker.
    expect(markEscalatedInRoadmap(root, [{ id: "a", at: "2026-11-06T03:00:00.000Z", escalationId: "esc-1" }]).updated).toEqual([
      "a",
    ])
    feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(escalationPendingOf(feature)).toBeUndefined()
    expect(escalatedAtOf(feature)).toBe("2026-11-06T03:00:00.000Z")
  })
})

// The provenance gate requires a non-terminal feature to point under
// `docs/backlog/working/`, but the audit's re-open paths only rewrote the
// status. That left an archived ticket in `finished/` and made every commit in
// the trunk fail its pre-commit hook. These tests pin the inverse move to the
// same code path as the archive step, in every path that re-opens an item.
describe("backlog file lifecycle on re-open", () => {
  const ticket = "# A\n\n## AC\n- one\n"

  function finishedTree(root: string, rel: string, content = ticket): void {
    const file = path.join(root, rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, content)
  }

  it("moves the ticket back to working/ and rewrites source when a done feature is re-opened", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.24.0" }],
      features: [{ id: "b", title: "B", status: "planned" }],
    })
    writeJSON(path.join(root, "docs", "roadmap-finished.json"), {
      versions: [{ tag: "v1.24.0" }],
      features: [
        {
          id: "a",
          title: "A",
          status: "done",
          version: "v1.24.0",
          source: "docs/backlog/finished/1.24.0/a.md",
        },
      ],
    })
    finishedTree(root, "docs/backlog/finished/1.24.0/a.md")

    const reopened = reopenFeatures(root, ["a"], "FAIL a", "2026-11-06T00:00:00.000Z")
    expect(reopened.ok).toBe(true)
    expect(reopened.reopened).toEqual(["a"])
    expect(reopened.warnings).toEqual([])

    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features.find((item: any) => item.id === "a")
    // No remediation plan for this id, so the re-open schedules a fresh fix.
    expect(feature.status).toBe("planned")
    expect(feature.source).toBe("docs/backlog/working/1.24.0/a.md")
    // Content is preserved byte-for-byte and the finished copy is gone; the
    // emptied release folder is pruned.
    expect(readFileSync(path.join(root, "docs/backlog/working/1.24.0/a.md"), "utf8")).toBe(ticket)
    expect(existsSync(path.join(root, "docs/backlog/finished/1.24.0/a.md"))).toBe(false)
    expect(existsSync(path.join(root, "docs/backlog/finished/1.24.0"))).toBe(false)

    // The gate that blocked every trunk commit now accepts the item: the ticket
    // is imported (working/), so both sides of the check agree.
    expect(checkBacklogProvenance(root)).toEqual({ ok: true, checked: 1, working: 1, inbox: 0, issues: [] })
  })

  it("warns instead of crashing when the archived ticket is already missing", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.24.0" }],
      features: [],
    })
    writeJSON(path.join(root, "docs", "roadmap-finished.json"), {
      versions: [{ tag: "v1.24.0" }],
      features: [
        {
          id: "ghost",
          title: "Ghost",
          status: "done",
          version: "v1.24.0",
          source: "docs/backlog/finished/1.24.0/ghost.md",
        },
      ],
    })

    const reopened = reopenFeatures(root, ["ghost"], "FAIL ghost", "2026-11-06T00:00:00.000Z")
    expect(reopened.ok).toBe(true)
    expect(reopened.reopened).toEqual(["ghost"])
    expect(reopened.warnings.join("\n")).toContain("the file is missing")
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(feature.status).toBe("planned")
    expect(feature.source).toBe("docs/backlog/finished/1.24.0/ghost.md")
  })

  it("keeps a failed merged item merged and never fabricates an in_progress row", () => {
    // The PM4 incident: 30 merged items failed the audit and were written back
    // as `in_progress`. The pool adopted those rows as in-flight, the width
    // filled to zero free slots and the refill died. A failed merged item is
    // rework (its code is in the trunk), not a new start.
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.24.0" }],
      features: [
        {
          id: "a",
          title: "A",
          status: "merged",
          version: "v1.24.0",
          source: "docs/backlog/finished/1.24.0/a.md",
          review: { started_at: "2026-11-04T00:00:00.000Z", merged_sha: "abc123" },
        },
      ],
    })
    finishedTree(root, "docs/backlog/finished/1.24.0/a.md")

    const failed = settleReviews(root, { ok: false, at: "2026-11-04T01:00:00.000Z", head: "dead", error: "boom" })
    expect(failed.returned).toEqual(["a"])
    expect(failed.warnings).toEqual([])
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(feature.status).toBe("merged")
    expect(feature.review.merged_sha).toBe("abc123")
    expect(feature.review.failed_at).toBe("2026-11-04T01:00:00.000Z")
    expect(feature.review.audit.ok).toBe(false)
    // The ticket never leaves finished/: the code is already in the trunk.
    expect(feature.source).toBe("docs/backlog/finished/1.24.0/a.md")
    expect(existsSync(path.join(root, "docs/backlog/finished/1.24.0/a.md"))).toBe(true)
  })

  it("records the batch-review verdict on the row and proves promotion from it", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [
        {
          id: "a",
          title: "A",
          status: "merged",
          review: { started_at: "2026-11-04T00:00:00.000Z", merged_sha: "abc123" },
        },
      ],
    })

    const before = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(batchEvidencePassed(before)).toBe(false)
    expect(batchEvidenceGate([before])).toMatchObject({ ok: false, unproven: ["a"] })

    const written = recordBatchVerdict(root, "a", {
      status: "pass",
      reason: "single item, nothing cross-item to review",
      batchId: "a",
      at: "2026-11-04T00:30:00.000Z",
    })
    expect(written.ok).toBe(true)
    expect(written.changed).toBe(true)

    const after = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(after.status).toBe("merged")
    expect(after.review.batch).toMatchObject({ status: "pass", batchId: "a" })
    expect(batchEvidencePassed(after)).toBe(true)

    // Idempotent: re-recording the same verdict rewrites nothing.
    const again = recordBatchVerdict(root, "a", {
      status: "pass",
      reason: "single item, nothing cross-item to review",
      batchId: "a",
      at: "2026-11-05T00:30:00.000Z",
    })
    expect(again.changed).toBe(false)
  })

  it("treats an explicit waiver as proof and never needs the gitignored ledger", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [
        {
          id: "a",
          title: "A",
          status: "merged",
          notes: "Completion audit FAILED: no batch-review verdict",
          review: {
            started_at: "2026-11-04T00:00:00.000Z",
            merged_sha: "abc123",
            failed_at: "2026-11-04T01:00:00.000Z",
            audit: { ok: false, at: "2026-11-04T01:00:00.000Z", error: "no batch-review verdict" },
          },
        },
      ],
    })
    recordBatchVerdict(
      root,
      "a",
      {
        status: "waived",
        reason: "merged before the batch-review gate existed",
        at: "2026-11-04T00:30:00.000Z",
      },
      { clearFailedAudit: true },
    )
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(batchEvidencePassed(feature)).toBe(true)
    expect(batchEvidenceGate([feature]).ok).toBe(true)
    // The failed verdict is gone (the next audit re-runs the directives), but the
    // failure stays visible in the row's notes.
    expect(feature.review.audit).toBeUndefined()
    expect(feature.review.failed_at).toBeUndefined()
    expect(feature.notes).toContain("Completion audit FAILED")
    expect(existsSync(path.join(root, ".nocowboy", "audit", "batch-review.json"))).toBe(false)
  })

  it("requeues an in_progress row with no worktree back to planned", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "a", title: "A", status: "in_progress", review: { started_at: "2026-11-04T00:00:00.000Z" } }],
    })
    const requeued = requeueFeature(root, "a", "no worktree and no merge proof")
    expect(requeued.ok).toBe(true)
    expect(requeued.changed).toBe(true)
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    expect(feature.status).toBe("planned")
    expect(feature.notes).toContain("requeued")
    // A row with no status transition is a no-op, not a rewrite.
    const again = requeueFeature(root, "a", "again")
    expect(again.changed).toBe(false)
  })

  it("attaches a repair plan without changing the status or moving the ticket", () => {
    const plan: import("@/nocowboy/roadmap/remediation").RemediationPlan = {
      kind: "machine",
      reason: "FAIL a",
      why: "test-failure",
      failed: [{ type: "cmd", target: "pnpm test" }],
      agents: ["worker", "reviewer"],
      epic: false,
    }
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.24.0" }],
      features: [
        {
          id: "a",
          title: "A",
          status: "merged",
          version: "v1.24.0",
          source: "docs/backlog/finished/1.24.0/a.md",
        },
      ],
    })
    finishedTree(root, "docs/backlog/finished/1.24.0/a.md")

    const attached = attachRemediation(root, ["a"], new Map([["a", plan]]), "2026-11-06T00:00:00.000Z")
    expect(attached.updated).toEqual(["a"])
    expect(attached.warnings).toEqual([])
    const feature = readJSON(path.join(root, "docs", "roadmap.json")).features[0]
    // Attaching a plan is bookkeeping, not a lifecycle transition: the row is
    // still a merged item (rework goes through the slot pool) and its ticket
    // stays finished/ — moving it would make the audit's demotion leak back in.
    expect(feature.status).toBe("merged")
    expect(feature.source).toBe("docs/backlog/finished/1.24.0/a.md")
    expect(feature.remediation).toMatchObject({ reason: "FAIL a", attempts: 1 })
  })

  it("still finishes the ticket again when the re-opened item becomes done", () => {
    const root = tmpProject()
    writeJSON(path.join(root, "docs", "roadmap.json"), {
      versions: [{ tag: "v1.24.0" }],
      features: [],
    })
    writeJSON(path.join(root, "docs", "roadmap-finished.json"), {
      versions: [{ tag: "v1.24.0" }],
      features: [
        {
          id: "a",
          title: "A",
          status: "done",
          version: "v1.24.0",
          source: "docs/backlog/finished/1.24.0/a.md",
        },
      ],
    })
    finishedTree(root, "docs/backlog/finished/1.24.0/a.md")
    expect(reopenFeatures(root, ["a"], "FAIL a", "2026-11-06T00:00:00.000Z").warnings).toEqual([])

    // The fix lands; the item is archived again.
    const active = readJSON(path.join(root, "docs", "roadmap.json"))
    active.features.find((item: any) => item.id === "a").status = "done"
    writeJSON(path.join(root, "docs", "roadmap.json"), active)

    const archived = archiveTerminalFeatures(root)
    expect(archived.ok).toBe(true)
    expect(archived.backlogFilesMoved).toBe(1)
    const finished = readJSON(path.join(root, "docs", "roadmap-finished.json")).features.find((item: any) => item.id === "a")
    expect(finished.source).toBe("docs/backlog/finished/1.24.0/a.md")
    expect(readFileSync(path.join(root, "docs/backlog/finished/1.24.0/a.md"), "utf8")).toBe(ticket)
    expect(existsSync(path.join(root, "docs/backlog/working/1.24.0/a.md"))).toBe(false)
  })
})

// A roadmap write is synchronous, so it runs on the event loop and gives up
// after the lock's sync timeout. Callers of these functions have always handled
// the `{ok:false, error}` contract and nothing else — the conductor's item
// pipeline, `roadmap archive`, the startup migration — so a trunk held by
// another live process must arrive as that result, never as a throw.
describe("busy trunk", () => {
  /** A trunk lock owned by a live pid: the "another run owns it" state. */
  function holdTrunk(root: string): string {
    const common = path.resolve(root, git(root, "rev-parse", "--git-common-dir"))
    const dir = path.join(common, "nocowboy-state", "locks", "trunk.lock")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      path.join(dir, "owner.json"),
      JSON.stringify({
        token: "test-holder",
        pid: process.ppid,
        host: os.hostname(),
        bootId: currentBootId(),
        at: new Date().toISOString(),
      }) + "\n",
    )
    return dir
  }

  it("a write reports a busy trunk as a failed result and leaves the roadmap untouched", () => {
    const root = tmpGitProject([{ id: "item", status: "planned" }])
    holdTrunk(root)

    const result = markFeatureInReview(root, "item")

    expect(result.ok).toBe(false)
    expect(result.changed).toBe(false)
    expect(result.error).toContain("busy")
    expect(readJSON(path.join(root, "docs", "roadmap.json")).features[0].status).toBe("planned")
  }, 15_000)

  it("the startup migration is a single attempt, not a wait", () => {
    const root = tmpGitProject([{ id: "item", status: "planned" }])
    holdTrunk(root)
    const started = Date.now()

    const result = migrateStatusModel(root, undefined, { timeoutMs: 0 })

    expect(result.ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(500)
  })
})
