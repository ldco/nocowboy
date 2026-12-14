/**
 * The backlog is a human inbox.
 *
 * Two mechanical gates stand between an unattended caller and a roadmap
 * mutation: a one-shot approval token minted by the toolbar dialog, and a
 * terminal check on the CLI. Both are tested here — the incident they prevent
 * (84 tickets imported with no human decision, 2026-11-13) must not be
 * reproducible by either path.
 *
 * The token is bound to the unit the person confirmed: approving one release
 * folder must not import the whole inbox.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  BACKLOG_APPROVAL_TTL_MS,
  BACKLOG_IMPORT_REJECTION,
  consumeBacklogImportApproval,
  consumeBacklogImportFileApproval,
  cliImportRefusal,
  issueBacklogImportApproval,
  resetBacklogImportApprovals,
} from "@/nocowboy/roadmap/backlog-import-guard"

const ALL = "all"
const RELEASE = "dir:1.8.6"

describe("backlog import approval", () => {
  beforeEach(() => resetBacklogImportApprovals())

  it("accepts a minted token exactly once for the confirmed unit", () => {
    const token = issueBacklogImportApproval(ALL)
    expect(consumeBacklogImportApproval(token, ALL)).toBe(true)
    expect(consumeBacklogImportApproval(token, ALL)).toBe(false)
  })

  it("refuses absent, foreign and empty tokens", () => {
    issueBacklogImportApproval(ALL)
    expect(consumeBacklogImportApproval(undefined, ALL)).toBe(false)
    expect(consumeBacklogImportApproval("", ALL)).toBe(false)
    expect(consumeBacklogImportApproval("f".repeat(64), ALL)).toBe(false)
  })

  it("refuses a token minted for a different unit and burns it", () => {
    const token = issueBacklogImportApproval(RELEASE)
    expect(consumeBacklogImportApproval(token, ALL)).toBe(false)
    // A mismatched attempt is still a use: the one-shot token cannot be retried.
    expect(consumeBacklogImportApproval(token, RELEASE)).toBe(false)
  })

  it("refuses a token after its lifetime", () => {
    const now = 1_000_000
    const token = issueBacklogImportApproval(ALL, now)
    expect(consumeBacklogImportApproval(token, ALL, now + BACKLOG_APPROVAL_TTL_MS)).toBe(true)

    const late = issueBacklogImportApproval(ALL, now)
    expect(consumeBacklogImportApproval(late, ALL, now + BACKLOG_APPROVAL_TTL_MS + 1)).toBe(false)
  })

  it("mints a distinct token per confirmation", () => {
    const first = issueBacklogImportApproval(ALL)
    const second = issueBacklogImportApproval(ALL)
    expect(first).not.toBe(second)
    expect(first.length).toBeGreaterThanOrEqual(64)
    expect(consumeBacklogImportApproval(first, ALL)).toBe(true)
    expect(consumeBacklogImportApproval(second, ALL)).toBe(true)
  })

  it("forgets outstanding approvals when the test hook resets them", () => {
    const token = issueBacklogImportApproval(ALL)
    resetBacklogImportApprovals()
    expect(consumeBacklogImportApproval(token, ALL)).toBe(false)
  })
})

describe("refusal contract", () => {
  it("keeps one prefix the TUI classifies an answer by", () => {
    expect(BACKLOG_IMPORT_REJECTION).toBe("Backlog ingestion rejected")
  })
})

describe("NC-4 headless file marker", () => {
  const markerPath = join(tmpdir(), "test-marker-" + Math.random().toString(36).slice(2) + ".go")

  beforeEach(() => {
    try {
      unlinkSync(markerPath)
    } catch {
      /* not present */
    }
  })

  afterEach(() => {
    try {
      unlinkSync(markerPath)
    } catch {
      /* not present */
    }
  })

  it("accepts a fresh marker for the bound scope and consumes it", () => {
    writeFileSync(markerPath, JSON.stringify({ scope: "files", issuedAt: Date.now() }), "utf-8")
    expect(consumeBacklogImportFileApproval(markerPath, "files").ok).toBe(true)
    expect(consumeBacklogImportFileApproval(markerPath, "files").ok).toBe(false)
  })

  it("refuses missing, malformed and mismatched markers", () => {
    expect(consumeBacklogImportFileApproval(markerPath, "files").ok).toBe(false)
    writeFileSync(markerPath, "not json", "utf-8")
    expect(consumeBacklogImportFileApproval(markerPath, "files").ok).toBe(false)
    writeFileSync(markerPath, JSON.stringify({ scope: "dir:1.0.0", issuedAt: Date.now() }), "utf-8")
    expect(consumeBacklogImportFileApproval(markerPath, "all").ok).toBe(false)
    // A mismatched attempt is still a use: the one-shot marker cannot be retried.
    expect(consumeBacklogImportFileApproval(markerPath, "dir:1.0.0").ok).toBe(false)
  })

  it("refuses an expired marker but consumes it anyway", () => {
    const now = 1_000_000
    writeFileSync(markerPath, JSON.stringify({ scope: "files", issuedAt: now }), "utf-8")
    expect(consumeBacklogImportFileApproval(markerPath, "files", now + BACKLOG_APPROVAL_TTL_MS + 1).ok).toBe(false)
    expect(existsSync(markerPath)).toBe(false)
  })
})

describe("CLI import is closed", () => {
  it("refuses every caller and points at the TUI control", () => {
    // A TTY check was bypassable with the script utility allocating a pty: the
    // pty answers the confirmation. The CLI now refuses unconditionally.
    const refusal = cliImportRefusal()
    expect(refusal).toContain("not available from the command line")
    expect(refusal).toContain("TUI")
  })
})
