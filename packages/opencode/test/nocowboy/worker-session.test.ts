import { describe, expect, it } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MAX_TASK_ATTEMPTS,
  clearApproval,
  directoryForSession,
  clearTaskRecord,
  clearWorkerSession,
  exhaustedTasks,
  hasApproval,
  nextTaskRecord,
  parentAbortExempts,
  resetExhaustedTaskRecords,
  readTaskRecord,
  readWorkerSession,
  recordApproval,
  recordWorkerSession,
  resumeDecision,
  resumeItemId,
  shouldResumeRecorded,
  worktreeItemId,
  writeTaskRecord,
} from "@/nocowboy/roadmap/worker-session"

describe("nextTaskRecord — attempt accounting", () => {
  it("a successful attempt resets the budget", () => {
    expect(nextTaskRecord(true, false, { state: "interrupted", attempts: 2 })).toEqual({
      state: "completed",
      attempts: 0,
    })
  })

  it("a real failure increments the attempt budget", () => {
    expect(nextTaskRecord(false, false, { state: "interrupted", attempts: 1 })).toEqual({
      state: "interrupted",
      attempts: 2,
    })
    expect(nextTaskRecord(false, false, { state: "completed", attempts: 0 })).toEqual({
      state: "interrupted",
      attempts: 1,
    })
    expect(nextTaskRecord(false, false, undefined)).toEqual({ state: "interrupted", attempts: 1 })
  })

  it("a parent abort (TUI restart, /stop) does not burn the budget", () => {
    // Three restarts must not turn a healthy item into "exhausted": the human
    // ended the attempt, the worker did not fail. PM4 2026-11-13 froze the pool
    // this way (four items interrupted/3 while their workers were running).
    expect(nextTaskRecord(false, true, { state: "interrupted", attempts: 3 })).toEqual({
      state: "interrupted",
      attempts: 3,
    })
    expect(nextTaskRecord(false, true, { state: "interrupted", attempts: 1 })).toEqual({
      state: "interrupted",
      attempts: 1,
    })
    expect(nextTaskRecord(false, true, undefined)).toEqual({ state: "interrupted", attempts: 0 })
  })
})

describe("resetExhaustedTaskRecords — a new run grants a fresh budget", () => {
  it("resets only exhausted interrupted records and keeps the interruption", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nc-worker-reset-"))
    try {
      writeTaskRecord(root, "item-1", "worker", { state: "interrupted", attempts: MAX_TASK_ATTEMPTS })
      writeTaskRecord(root, "item-2", "worker", { state: "interrupted", attempts: 1 })
      writeTaskRecord(root, "item-3", "reviewer", { state: "completed", attempts: 0 })
      expect(exhaustedTasks(root, ["item-1"])).toEqual([
        { item: "item-1", agent: "worker", attempts: MAX_TASK_ATTEMPTS, max: MAX_TASK_ATTEMPTS },
      ])

      expect(resetExhaustedTaskRecords(root)).toEqual(["item-1"])
      expect(readTaskRecord(root, "item-1", "worker")).toEqual({ state: "interrupted", attempts: 0 })
      // A live retry and a completed run are untouched.
      expect(readTaskRecord(root, "item-2", "worker")).toEqual({ state: "interrupted", attempts: 1 })
      expect(readTaskRecord(root, "item-3", "reviewer")).toEqual({ state: "completed", attempts: 0 })
      expect(exhaustedTasks(root, ["item-1", "item-2", "item-3"])).toEqual([])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("worker-session", () => {
  it("derives the item only from a managed worktree", () => {
    expect(worktreeItemId("/repo/.nocowboy/worktrees/ds-12-drift-gate", "/repo")).toBe("ds-12-drift-gate")
    expect(worktreeItemId("/repo/src", "/repo")).toBeUndefined()
    expect(worktreeItemId("/elsewhere/.nocowboy/worktrees/x", "/repo")).toBeUndefined()
  })

  it("records, reads and clears one worker per item", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nc-worker-session-"))
    try {
      expect(readWorkerSession(root, "item-1", "worker")).toBeUndefined()
      recordWorkerSession(root, "item-1", "worker", "ses_abc")
      recordWorkerSession(root, "item-1", "reviewer", "ses_rev")
      expect(readWorkerSession(root, "item-1", "worker")).toBe("ses_abc")
      expect(readWorkerSession(root, "item-1", "reviewer")).toBe("ses_rev")
      clearWorkerSession(root, "item-1")
      expect(readWorkerSession(root, "item-1", "reviewer")).toBeUndefined()
      expect(readWorkerSession(root, "item-1", "worker")).toBeUndefined()
      // Clearing an unknown item is a no-op, not a failure.
      clearWorkerSession(root, "missing")
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("resolves the item worktree recorded for a session", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nc-worker-directory-"))
    try {
      expect(directoryForSession(root, "ses_none")).toBeUndefined()
      recordWorkerSession(root, "item-a", "worker", "ses_a")
      recordWorkerSession(root, "item-b", "reviewer", "ses_b")
      // An item id may contain dots; only the last suffix is the agent.
      recordWorkerSession(root, "item.v2", "worker", "ses_v2")
      expect(directoryForSession(root, "ses_a")).toBe(path.join(root, ".nocowboy", "worktrees", "item-a"))
      expect(directoryForSession(root, "ses_b")).toBe(path.join(root, ".nocowboy", "worktrees", "item-b"))
      expect(directoryForSession(root, "ses_v2")).toBe(path.join(root, ".nocowboy", "worktrees", "item.v2"))
      // A trunk or arbitrary-directory record names no worktree to resume in.
      recordWorkerSession(root, "__trunk__", "worker", "ses_t")
      recordWorkerSession(root, "__dir__/src", "worker", "ses_d")
      expect(directoryForSession(root, "ses_t")).toBeUndefined()
      expect(directoryForSession(root, "ses_d")).toBeUndefined()
      // A lookup key is not a path: a traversal segment never resolves.
      recordWorkerSession(root, "..", "worker", "ses_up")
      expect(directoryForSession(root, "ses_up")).toBeUndefined()
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("derives a resume key for every task directory, not just worktrees", () => {
    expect(resumeItemId("/repo/.nocowboy/worktrees/ds-12-drift-gate", "/repo")).toBe("ds-12-drift-gate")
    expect(resumeItemId("/repo", "/repo")).toBe("__trunk__")
    expect(resumeItemId("/repo/", "/repo")).toBe("__trunk__")
    expect(resumeItemId("/repo/src", "/repo")).toBe("__dir__/src")
    expect(resumeItemId("/elsewhere", "/repo")).toBeUndefined()
  })

  it("resumes an interrupted non-worktree run and escalates after the budget", () => {
    const base = { recordedID: "ses_child", found: true, parentMatches: true, worktree: false }
    expect(resumeDecision({ ...base, record: undefined })).toBe("create")
    expect(resumeDecision({ ...base, record: { state: "completed", attempts: 0 } })).toBe("create")
    expect(resumeDecision({ ...base, record: { state: "running", attempts: 0 } })).toBe("create")
    expect(resumeDecision({ ...base, record: { state: "interrupted", attempts: 1 } })).toBe("resume")
    expect(resumeDecision({ ...base, record: { state: "interrupted", attempts: MAX_TASK_ATTEMPTS } })).toBe("exhausted")
    // A worktree keeps one worker per item across normal completions.
    expect(resumeDecision({ ...base, worktree: true, record: { state: "completed", attempts: 0 } })).toBe("resume")
    expect(resumeDecision({ ...base, worktree: true, record: { state: "interrupted", attempts: MAX_TASK_ATTEMPTS } })).toBe("exhausted")
    // Never resume without a live child, a matching parent, or with an explicit id.
    expect(resumeDecision({ ...base, found: false, record: { state: "interrupted", attempts: 1 } })).toBe("create")
    expect(resumeDecision({ ...base, parentMatches: false, record: { state: "interrupted", attempts: 1 } })).toBe("create")
    expect(resumeDecision({ ...base, explicitTaskID: "ses_x", record: { state: "interrupted", attempts: 9 } })).toBe("create")
  })

  it("persists the per-item attempt record and clears it with the worker", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nc-task-record-"))
    try {
      expect(readTaskRecord(root, "__trunk__", "worker")).toBeUndefined()
      writeTaskRecord(root, "__trunk__", "worker", { state: "interrupted", attempts: 2 })
      expect(readTaskRecord(root, "__trunk__", "worker")).toEqual({ state: "interrupted", attempts: 2 })
      writeTaskRecord(root, "__trunk__", "worker", { state: "completed", attempts: 0 })
      expect(readTaskRecord(root, "__trunk__", "worker")).toEqual({ state: "completed", attempts: 0 })
      recordWorkerSession(root, "__trunk__", "worker", "ses_x")
      clearWorkerSession(root, "__trunk__")
      expect(readTaskRecord(root, "__trunk__", "worker")).toBeUndefined()
      expect(readWorkerSession(root, "__trunk__", "worker")).toBeUndefined()
      clearTaskRecord(root, "__trunk__", "worker")
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("reports a spent retry budget as an exhausted task", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nc-exhausted-tasks-"))
    try {
      expect(exhaustedTasks(root, ["item-1"])).toEqual([])
      // A live attempt is `running`, never "stuck" — the foreground path now
      // writes this marker at start, so a resumed worker does not freeze claims.
      writeTaskRecord(root, "item-1", "worker", { state: "running", attempts: MAX_TASK_ATTEMPTS })
      expect(exhaustedTasks(root, ["item-1"])).toEqual([])
      writeTaskRecord(root, "item-1", "reviewer", { state: "interrupted", attempts: 2 })
      expect(exhaustedTasks(root, ["item-1"])).toEqual([])
      writeTaskRecord(root, "item-1", "reviewer", {
        state: "interrupted",
        attempts: MAX_TASK_ATTEMPTS,
      })
      expect(exhaustedTasks(root, ["item-1"])).toEqual([
        { item: "item-1", agent: "reviewer", attempts: MAX_TASK_ATTEMPTS, max: MAX_TASK_ATTEMPTS },
      ])
      // A completed run is progress, not a stuck review.
      writeTaskRecord(root, "item-2", "worker", { state: "completed", attempts: 0 })
      expect(exhaustedTasks(root, ["item-2"])).toEqual([])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("records and clears the reviewer approval marker", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nc-worker-approval-"))
    try {
      expect(hasApproval(root, "item-1")).toBe(false)
      recordApproval(root, "item-1")
      expect(hasApproval(root, "item-1")).toBe(true)
      clearApproval(root, "item-1")
      expect(hasApproval(root, "item-1")).toBe(false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("resumes only a recorded live child when no explicit task_id is given", () => {
    expect(shouldResumeRecorded({ explicitTaskID: "ses_explicit", recordedID: "ses_old", found: true, parentMatches: true })).toBe(false)
    expect(shouldResumeRecorded({ recordedID: "ses_old", found: false, parentMatches: true })).toBe(false)
    expect(shouldResumeRecorded({ recordedID: "ses_old", found: true, parentMatches: false })).toBe(false)
    expect(shouldResumeRecorded({ found: true, parentMatches: true })).toBe(false)
    expect(shouldResumeRecorded({ recordedID: "ses_old", found: true, parentMatches: true })).toBe(true)
  })
})

describe("parentAbortExempts — a watchdog trip is a real failure (ADR-027)", () => {
  it("a human abort (no trip) does not spend the budget", () => {
    expect(parentAbortExempts(true, false)).toBe(true)
  })

  it("a watchdog trip counts even when the parent signal is also aborted", () => {
    expect(parentAbortExempts(true, true)).toBe(false)
    expect(parentAbortExempts(false, true)).toBe(false)
    expect(parentAbortExempts(false, false)).toBe(false)
  })

  it("three watchdog trips exhaust the review budget and stop re-dispatch", () => {
    let record: ReturnType<typeof nextTaskRecord> = { state: "interrupted", attempts: 0 }
    for (let i = 0; i < MAX_TASK_ATTEMPTS; i++) {
      // The parent signal is aborted on every trip; the trip must still count.
      record = nextTaskRecord(false, parentAbortExempts(true, true), record)
    }
    expect(record).toEqual({ state: "interrupted", attempts: MAX_TASK_ATTEMPTS })
    expect(
      resumeDecision({ recordedID: "s", found: true, parentMatches: true, worktree: true, record }),
    ).toBe("exhausted")
  })
})
