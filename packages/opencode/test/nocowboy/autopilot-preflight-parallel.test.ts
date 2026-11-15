import { describe, expect, it } from "bun:test"
import { Autopilot } from "@/nocowboy/session/autopilot"

// A parallel run's slot width is the difference between "finish what is open"
// and "keep the pool full": a claimed item whose worker never started must be
// started, not treated as work in flight. These cases pin both wordings, since
// the same preflight serves a sequential run.

describe("Autopilot.preflightInstruction in a parallel run", () => {
  it("starts a claimed item that never got a worker instead of calling it work in flight", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 9 feature(s)",
      inProgress: [],
      inReview: [],
      merged: [],
      worktrees: [
        { id: "doc-05", directory: "/tmp/wt/doc-05", branch: "task/doc-05", dirty: [], commits: 0 },
        { id: "gov-04", directory: "/tmp/wt/gov-04", branch: "task/gov-04", dirty: [], commits: 0 },
      ],
      parallel: 8,
    })
    expect(text).toContain("doc-05: 0 uncommitted file(s), 0 commit(s) on task/doc-05")
    expect(text).toContain("no work yet; dispatch a worker")
    expect(text).toContain("PREPARED, NOT STARTED: doc-05, gov-04")
    expect(text).toContain("NEXT STEP: dispatch a worker for doc-05, gov-04 now")
    expect(text).not.toContain("RESUME FIRST")
    expect(text).not.toContain("Nothing is in progress")
  })

  it("does not queue an in_progress item whose worktree is still empty for a second worker", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 9 feature(s)",
      inProgress: ["stage-one"],
      inReview: [],
      merged: [],
      worktrees: [
        { id: "stage-one", directory: "/tmp/wt/stage-one", branch: "task/stage-one", dirty: [], commits: 0 },
      ],
      parallel: 8,
    })
    // The state block still reports the empty worktree honestly...
    expect(text).toContain("task/stage-one — /tmp/wt/stage-one — no work yet; dispatch a worker")
    // ...but the resume and next-step lines must not dispatch a SECOND worker for it.
    expect(text).toContain("RESUME FIRST: continue stage-one from the state above.")
    expect(text).toContain("NEXT STEP: resume stage-one first — keep the pool at 8")
    expect(text).not.toContain("dispatch a worker now for stage-one")
    expect(text).not.toContain("PREPARED, NOT STARTED")
  })

  it("keeps a parallel pool full beside the resumed work", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 9 feature(s)",
      inProgress: ["devops"],
      inReview: ["ui-02"],
      merged: [],
      worktrees: [
        { id: "devops", directory: "/tmp/wt/devops", branch: "task/devops", dirty: ["a.ts"], commits: 1 },
        { id: "ts-01", directory: "/tmp/wt/ts-01", branch: "task/ts-01", dirty: [], commits: 0 },
      ],
      parallel: 8,
    })
    expect(text).toContain("RESUME FIRST: continue devops, ui-02 from the state above, and dispatch a worker now for ts-01")
    expect(text).toContain("fill every free slot with the items this preflight names")
    expect(text).toContain("REVIEW GATE: ui-02 is with the reviewer")
    expect(text).not.toContain("before starting new work")
    expect(text).toContain("NEXT STEP: resume devops, ui-02 first, and dispatch a worker now for ts-01")
    expect(text).toContain("keep the pool at 8")
    expect(text).not.toContain("Do not start a planned item")
  })

  it("keeps the sequential wording when the pool has one slot", () => {
    const text = Autopilot.preflightInstruction({
      health: "Roadmap health: ok — 2 feature(s)",
      inProgress: ["a"],
      inReview: [],
      merged: [],
      worktrees: [{ id: "a", directory: "/tmp/wt/a", branch: "task/a", dirty: ["src/a.ts"], commits: 1 }],
    })
    expect(text).toContain("Do not start a planned item while this work is open")
    expect(text).toContain("Do NOT run completion-audit or merge another item first")
    expect(text).not.toContain("fill every free slot")
    expect(text).not.toContain("A parallel run keeps up to")
  })
})

describe("Autopilot.resumeInstruction in a parallel run", () => {
  it("fills a parallel pool instead of forbidding new work", () => {
    const text = Autopilot.resumeInstruction(8)
    expect(text).toContain("The pool has 8 slots")
    expect(text).toContain("fill the remaining free slots with ready items")
    expect(text).not.toContain("Never start a new roadmap item")
  })
})
