import { describe, expect, it, beforeEach } from "bun:test"
import {
  DEFAULT_MAX_TURNS,
  DEFAULT_ROADMAP_PARALLEL,
  GoalService,
  ROADMAP_PARALLEL_MAX,
  auditAttemptNeeded,
  auditPending,
  roadmapParallel,
} from "@/nocowboy/session/goal"

describe("GoalService", () => {
  beforeEach(() => {
    GoalService.clear("test-session-1")
    GoalService.clear("test-session-2")
  })

  it("sets and gets a goal with default max turns", () => {
    GoalService.set("test-session-1", "all tests pass")
    const goal = GoalService.get("test-session-1")
    expect(goal).toBeDefined()
    expect(goal?.condition).toBe("all tests pass")
    expect(goal?.react).toBe(0)
    expect(goal?.maxTurns).toBe(DEFAULT_MAX_TURNS)
    expect(goal?.createdAt).toBeGreaterThan(0)
  })

  it("sets and gets a goal with custom max turns", () => {
    GoalService.set("test-session-1", "lint is clean", 5)
    const goal = GoalService.get("test-session-1")
    expect(goal?.maxTurns).toBe(5)
  })

  it("returns undefined for unknown session", () => {
    expect(GoalService.get("nonexistent")).toBeUndefined()
  })

  it("clears a goal", () => {
    GoalService.set("test-session-1", "all tests pass")
    GoalService.clear("test-session-1")
    expect(GoalService.get("test-session-1")).toBeUndefined()
  })

  it("bumpReact increments the counter", () => {
    GoalService.set("test-session-1", "all tests pass")
    expect(GoalService.bumpReact("test-session-1")).toBe(1)
    expect(GoalService.bumpReact("test-session-1")).toBe(2)
    expect(GoalService.get("test-session-1")?.react).toBe(2)
  })

  it("bumpReact returns 0 for unknown session", () => {
    expect(GoalService.bumpReact("nonexistent")).toBe(0)
  })

  it("transfers a live run to another session without resetting its turns", () => {
    GoalService.set("test-session-1", "the roadmap", 10, true, true, true, 4)
    GoalService.bumpReact("test-session-1")
    GoalService.bumpReact("test-session-1")

    const moved = GoalService.transfer("test-session-1", "test-session-2")
    expect(moved?.condition).toBe("the roadmap")
    expect(moved?.react).toBe(2)
    expect(moved?.roadmap).toBe(true)
    expect(moved?.parallel).toBe(4)
    // Exactly one conductor drives the run afterwards.
    expect(GoalService.get("test-session-1")).toBeUndefined()
    // Not "restored from a previous process" in the new session.
    expect(moved?.createdAt).toBeGreaterThanOrEqual(Date.now() - 1_000)
  })

  it("transfer is a no-op for an unknown session", () => {
    expect(GoalService.transfer("nonexistent", "test-session-2")).toBeUndefined()
  })

  it("exhausted is false before budget is spent", () => {
    GoalService.set("test-session-1", "all tests pass", 3)
    expect(GoalService.exhausted("test-session-1")).toBe(false)
    GoalService.bumpReact("test-session-1")
    GoalService.bumpReact("test-session-1")
    expect(GoalService.exhausted("test-session-1")).toBe(false)
    GoalService.bumpReact("test-session-1")
    expect(GoalService.exhausted("test-session-1")).toBe(true)
  })

  it("exhausted is false for unknown session", () => {
    expect(GoalService.exhausted("nonexistent")).toBe(false)
  })

  it("sessions are isolated", () => {
    GoalService.set("test-session-1", "goal one", 2)
    GoalService.set("test-session-2", "goal two", 10)
    GoalService.bumpReact("test-session-1")
    GoalService.bumpReact("test-session-1")
    expect(GoalService.exhausted("test-session-1")).toBe(true)
    expect(GoalService.exhausted("test-session-2")).toBe(false)
    expect(GoalService.get("test-session-2")?.condition).toBe("goal two")
  })

  it("audits merged work at the end, never a ticket still with the reviewer", () => {
    GoalService.set("test-session-1", "roadmap", 0, true, true)
    const fresh = GoalService.get("test-session-1")!
    // No merged work: never due.
    expect(auditPending(fresh, { merged: [], inReview: [], ready: [], inProgress: [] })).toBe(false)
    // A ticket still with the reviewer is not in the trunk yet.
    expect(auditPending(fresh, { merged: [], inReview: ["a"], ready: [], inProgress: [] })).toBe(false)
    // Pre-flight: merged work that predates this run is audited even while
    // startable successors remain.
    expect(auditPending(fresh, { merged: ["a"], inReview: [], ready: ["b"], inProgress: [] })).toBe(true)
    expect(auditPending(fresh, { merged: ["a"], inReview: [], ready: [], inProgress: [] })).toBe(true)
    // A stage still in progress or a ticket still in review: never due.
    expect(auditPending(fresh, { merged: ["a"], inReview: [], ready: ["b"], inProgress: ["c"] })).toBe(false)
    expect(auditPending(fresh, { merged: ["a"], inReview: ["c"], ready: [], inProgress: [] })).toBe(false)

    // After the pre-flight audit, merges this run defer the next audit to the end.
    GoalService.setAudit("test-session-1", { done: 0, head: "h", ok: true })
    GoalService.markMerged("test-session-1")
    const after = GoalService.get("test-session-1")!
    expect(after.preflight).not.toBe(true)
    expect(auditPending(after, { merged: ["a"], inReview: [], ready: ["b"], inProgress: [] })).toBe(false)
    expect(auditPending(after, { merged: ["a"], inReview: [], ready: [], inProgress: [] })).toBe(true)
  })

  it("is never due for a non-roadmap goal", () => {
    GoalService.set("test-session-2", "plain goal", 2)
    const goal = GoalService.get("test-session-2")!
    expect(auditPending(goal, { merged: [], inReview: ["a"], ready: [], inProgress: [] })).toBe(false)
  })

  it("records merges and clears them only on a passing audit", () => {
    GoalService.set("test-session-1", "roadmap", 0, true, true)
    GoalService.markMerged("test-session-1")
    expect(GoalService.get("test-session-1")?.mergedSinceAudit).toBe(1)
    GoalService.setAudit("test-session-1", { done: 5, head: "abc", ok: true })
    expect(GoalService.get("test-session-1")?.mergedSinceAudit).toBeUndefined()
    GoalService.markMerged("test-session-1")
    GoalService.setAudit("test-session-1", { done: 5, head: "abc", ok: false })
    expect(GoalService.get("test-session-1")?.mergedSinceAudit).toBe(1)
    expect(GoalService.get("test-session-1")?.audit?.ok).toBe(false)
  })

  it("does not move the audit baseline once set", () => {
    GoalService.set("test-session-1", "roadmap", 0, true, true)
    GoalService.ensureAuditBase("test-session-1", 5)
    GoalService.ensureAuditBase("test-session-1", 9)
    expect(GoalService.get("test-session-1")?.auditBase).toBe(5)
  })

  it("decides when the harness may run completion-audit itself", () => {
    const base = { pending: true, inProgress: [] as string[], head: "abc", done: 5 }
    expect(auditAttemptNeeded(base)).toBe(true)
    expect(auditAttemptNeeded({ ...base, pending: false })).toBe(false)
    expect(auditAttemptNeeded({ ...base, inProgress: ["item"] })).toBe(false)
    expect(
      auditAttemptNeeded({
        ...base,
        last: { done: 5, head: "abc", ok: false, at: 1 },
      }),
    ).toBe(false)
    expect(
      auditAttemptNeeded({
        ...base,
        last: { done: 5, head: "def", ok: false, at: 1 },
      }),
    ).toBe(true)
    // An interrupted attempt proved nothing (cancel/timeout/SIGKILL): retry it
    // automatically instead of leaving the run at "audit pending" with no fix.
    expect(
      auditAttemptNeeded({
        ...base,
        last: { done: 5, head: "abc", ok: false, at: 1, interrupted: true },
      }),
    ).toBe(true)
  })
})

describe("roadmapParallel", () => {
  it("defaults a roadmap batch to more than one worker", () => {
    expect(DEFAULT_ROADMAP_PARALLEL).toBeGreaterThan(1)
    expect(roadmapParallel(undefined)).toBe(DEFAULT_ROADMAP_PARALLEL)
  })

  it("clamps stored and parsed widths to a usable range", () => {
    expect(roadmapParallel(1)).toBe(1)
    expect(roadmapParallel(0)).toBe(1)
    expect(roadmapParallel(-3)).toBe(1)
    expect(roadmapParallel(Number.NaN)).toBe(1)
    expect(roadmapParallel(3.9)).toBe(3)
    expect(roadmapParallel(ROADMAP_PARALLEL_MAX + 5)).toBe(ROADMAP_PARALLEL_MAX)
  })
})
