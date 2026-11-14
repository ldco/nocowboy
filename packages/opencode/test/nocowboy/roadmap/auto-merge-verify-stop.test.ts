// ADR-025: a verify-refused merge is a deterministic human blocker. The harness
// escalates once and stops retrying instead of burning a slot on the same
// refusal (PM4 refused ops-03 four times).

import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { deterministicStop, escalateMergeStop, stopRepeats } from "@/nocowboy/roadmap/auto-merge"

const roots: string[] = []

function tmpRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-merge-verify-"))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function stopped(over: Partial<Record<string, unknown>> = {}) {
  return {
    kind: "stopped" as const,
    id: "ops-03-backup-retention-false-failure",
    reason: "verify" as const,
    error: '"ops-03-backup-retention-false-failure" has no verify directives (verify is not an array)',
    conflicts: [] as string[],
    at: "2026-01-01T00:00:00.000Z",
    ...over,
  }
}

describe("stopRepeats", () => {
  it("treats a verify refusal as a repeat from the FIRST stop", () => {
    expect(stopRepeats("verify", false)).toBe(true)
    expect(stopRepeats("verify", true)).toBe(true)
  })

  it("needs a second identical stop for every non-deterministic reason", () => {
    expect(stopRepeats("conflict", false)).toBe(false)
    expect(stopRepeats("conflict", true)).toBe(true)
    expect(stopRepeats("audit", false)).toBe(false)
  })
})

describe("escalateMergeStop", () => {
  it("files exactly one escalation per item and error", async () => {
    const root = tmpRoot()
    const calls: Array<{ name: string }> = []
    const file = (async (name: string) => {
      calls.push({ name })
      return { ok: true, text: "" }
    }) as any

    expect(escalateMergeStop(root, "ses_test", stopped(), file)).toBe(true)
    await Promise.resolve()
    expect(calls.map((call) => call.name)).toEqual(["nutausik_escalate"])

    // The same refusal is already recorded: a second drain files nothing.
    expect(escalateMergeStop(root, "ses_test", stopped(), file)).toBe(false)
    await Promise.resolve()
    expect(calls.length).toBe(1)
  })

  it("files a fresh escalation when the verify error changes", async () => {
    const root = tmpRoot()
    let calls = 0
    const file = (async () => {
      calls += 1
      return { ok: true, text: "" }
    }) as any

    expect(escalateMergeStop(root, undefined, stopped(), file)).toBe(true)
    expect(escalateMergeStop(root, undefined, stopped({ error: "a different missing directive" }), file)).toBe(true)
    await Promise.resolve()
    expect(calls).toBe(2)
  })

  it("ignores a stop that is not a verify refusal", () => {
    const root = tmpRoot()
    let calls = 0
    const file = (async () => {
      calls += 1
      return { ok: true, text: "" }
    }) as any
    expect(escalateMergeStop(root, undefined, stopped({ reason: "conflict" }), file)).toBe(false)
    expect(calls).toBe(0)
  })
})

describe("deterministicStop (ADR-026)", () => {
  it("treats verify and drift as deterministic", () => {
    expect(deterministicStop("verify")).toBe(true)
    expect(deterministicStop("drift")).toBe(true)
  })

  it("keeps conflict, audit and blocked non-deterministic", () => {
    expect(deterministicStop("conflict")).toBe(false)
    expect(deterministicStop("audit")).toBe(false)
    expect(deterministicStop("blocked")).toBe(false)
  })

  it("repeats drift from the FIRST stop, like verify", () => {
    expect(stopRepeats("drift", false)).toBe(true)
    expect(stopRepeats("drift", true)).toBe(true)
    // A conflict is still fixable in the worktree: it needs a second identical stop.
    expect(stopRepeats("conflict", false)).toBe(false)
    expect(stopRepeats("conflict", true)).toBe(true)
  })
})

describe("escalateMergeStop — drift (ADR-026)", () => {
  it("files exactly one escalation for a drift stop", async () => {
    const root = tmpRoot()
    const calls: Array<{ args: unknown }> = []
    const file = (async (_name: string, args: unknown) => {
      calls.push({ args })
      return { ok: true, text: "" }
    }) as any

    expect(escalateMergeStop(root, "ses_test", stopped({ reason: "drift", error: "trunk drift outside metadata" }), file)).toBe(true)
    await Promise.resolve()
    expect(calls.length).toBe(1)
    // Idempotent by item+error.
    expect(escalateMergeStop(root, "ses_test", stopped({ reason: "drift", error: "trunk drift outside metadata" }), file)).toBe(false)
    await Promise.resolve()
    expect(calls.length).toBe(1)
  })

  it("does nothing for a non-deterministic stop", () => {
    const root = tmpRoot()
    let calls = 0
    const file = (async () => {
      calls += 1
      return { ok: true, text: "" }
    }) as any
    expect(escalateMergeStop(root, undefined, stopped({ reason: "conflict" }), file)).toBe(false)
    expect(escalateMergeStop(root, undefined, stopped({ reason: "audit" }), file)).toBe(false)
    expect(calls).toBe(0)
  })
})
