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
