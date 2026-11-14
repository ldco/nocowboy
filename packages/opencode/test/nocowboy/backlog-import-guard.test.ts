/**
 * The backlog is a human inbox.
 *
 * Two mechanical gates stand between an unattended caller and a roadmap
 * mutation: a one-shot approval token minted by the toolbar dialog, and a
 * terminal check on the CLI. Both are tested here — the incident they prevent
 * (84 tickets imported with no human decision, 2026-11-13) must not be
 * reproducible by either path.
 */
import { beforeEach, describe, expect, it } from "bun:test"
import {
  BACKLOG_APPROVAL_TTL_MS,
  consumeBacklogImportApproval,
  interactiveImportRefusal,
  issueBacklogImportApproval,
  resetBacklogImportApprovals,
} from "@/nocowboy/roadmap/backlog-import-guard"

describe("backlog import approval", () => {
  beforeEach(() => resetBacklogImportApprovals())

  it("accepts a minted token exactly once", () => {
    const token = issueBacklogImportApproval()
    expect(consumeBacklogImportApproval(token)).toBe(true)
    expect(consumeBacklogImportApproval(token)).toBe(false)
  })

  it("refuses absent, foreign and empty tokens", () => {
    issueBacklogImportApproval()
    expect(consumeBacklogImportApproval(undefined)).toBe(false)
    expect(consumeBacklogImportApproval("")).toBe(false)
    expect(consumeBacklogImportApproval("f".repeat(64))).toBe(false)
  })

  it("refuses a token after its lifetime", () => {
    const now = 1_000_000
    const token = issueBacklogImportApproval(now)
    expect(consumeBacklogImportApproval(token, now + BACKLOG_APPROVAL_TTL_MS)).toBe(true)

    const late = issueBacklogImportApproval(now)
    expect(consumeBacklogImportApproval(late, now + BACKLOG_APPROVAL_TTL_MS + 1)).toBe(false)
  })

  it("mints a distinct token per confirmation", () => {
    const first = issueBacklogImportApproval()
    const second = issueBacklogImportApproval()
    expect(first).not.toBe(second)
    expect(first.length).toBeGreaterThanOrEqual(64)
    expect(consumeBacklogImportApproval(first)).toBe(true)
    expect(consumeBacklogImportApproval(second)).toBe(true)
  })

  it("forgets outstanding approvals when the test hook resets them", () => {
    const token = issueBacklogImportApproval()
    resetBacklogImportApprovals()
    expect(consumeBacklogImportApproval(token)).toBe(false)
  })
})

describe("CLI import requires an interactive terminal", () => {
  it("names the refusal for a non-interactive caller", () => {
    const refusal = interactiveImportRefusal(false)
    expect(refusal).toContain("not an interactive terminal")
    expect(refusal).toContain("human inbox")
  })

  it("lets a person at a terminal through to the confirmation", () => {
    expect(interactiveImportRefusal(true)).toBeUndefined()
  })
})
