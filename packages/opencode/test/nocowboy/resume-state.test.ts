import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { formatResumeState, resumeState } from "../../src/nocowboy/roadmap/resume-state"
import * as RunnerQueue from "../../src/nocowboy/roadmap/runner-queue"

// Resuming a run is a READ of the recorded stop state, never a re-derivation:
// the roadmap statuses, the durable runner queue and the live claims are the
// source of truth. This test pins every place a previous process can stop and
// the one deterministic next step printed first by audit/finish/resume.

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-resume-"))
  execFileSync("git", ["init", "-q"], { cwd: root })
  mkdirSync(path.join(root, "docs"), { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function roadmap(features: Array<{ id: string; status: string }>): void {
  writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ features }))
}

describe("resumeState", () => {
  test("reads pending merges, live claims, in_progress, in_review and merged-not-done", () => {
    roadmap([
      { id: "a", status: "in_progress" },
      { id: "b", status: "in_review" },
      { id: "c", status: "merged" },
      { id: "z", status: "done" },
    ])
    RunnerQueue.enqueueMerges(root, ["d"])
    const claim = RunnerQueue.claimItem(root, "e", { id: "runner-1", pid: process.pid })

    const state = resumeState(root)

    expect(state.inProgress).toEqual(["a"])
    expect(state.inReview).toEqual(["b"])
    expect(state.merged).toEqual(["c"])
    // A done row is not part of the stop state: it is finished.
    expect(state.merged).not.toContain("z")
    expect(state.pendingMerges).toEqual(["d"])
    expect(state.claims).toEqual([
      { item: "e", runnerId: "runner-1", worktree: RunnerQueue.worktreeDirectory(root, "e") },
    ])
    expect(state.nextStep).toContain("live runner holds")
    expect(state.nextStep).toContain("e")
    expect(claim.item).toBe("e")
  })

  test("prints one first line with all five stop places and the next step", () => {
    roadmap([
      { id: "a", status: "in_progress" },
      { id: "b", status: "in_review" },
      { id: "c", status: "merged" },
    ])
    RunnerQueue.enqueueMerges(root, ["d"])
    RunnerQueue.claimItem(root, "e", { id: "runner-1", pid: process.pid })

    const line = formatResumeState(resumeState(root))

    expect(line).toContain("pending merges: d")
    expect(line).toContain("in_progress: a")
    expect(line).toContain("in_review: b")
    expect(line).toContain("merged not done: c")
    expect(line).toContain("live claims: e (runner-1")
    expect(line).toContain("NEXT: ")
    expect(line.split("\n")).toHaveLength(1)
  })

  test("an empty state says so and starts the next batch", () => {
    roadmap([{ id: "z", status: "done" }])

    const state = resumeState(root)

    expect(state.inProgress).toEqual([])
    expect(state.merged).toEqual([])
    expect(state.nextStep).toBe("start the next ready batch")
    const line = formatResumeState(state)
    expect(line).toContain("pending merges: none")
    expect(line).toContain("in_progress: none")
    expect(line).toContain("merged not done: none")
  })

  test("merged work alone points at the completion audit, not the whole sweep", () => {
    roadmap([{ id: "c", status: "merged" }])

    const state = resumeState(root)

    expect(state.nextStep).toContain("completion audit")
    expect(state.nextStep).not.toContain("--all")
  })

  test("an unreadable queue degrades to an empty state instead of throwing", () => {
    // No roadmap, no git state: a resume read must never fail.
    const empty = mkdtempSync(path.join(os.tmpdir(), "nocowboy-resume-empty-"))
    try {
      const state = resumeState(empty)
      expect(state.inProgress).toEqual([])
      expect(state.nextStep).toBe("start the next ready batch")
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})
