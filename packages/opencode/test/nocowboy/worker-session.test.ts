import { describe, expect, it } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  clearApproval,
  clearWorkerSession,
  hasApproval,
  readWorkerSession,
  recordApproval,
  recordWorkerSession,
  shouldResumeRecorded,
  worktreeItemId,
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
