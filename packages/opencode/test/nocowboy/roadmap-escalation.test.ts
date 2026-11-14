/**
 * Escalation delivery for a blocked roadmap item (ADR-024).
 *
 * `archive.ts` marks the state (`escalation_pending`); this is the audit half:
 * file it once through NUTAUSIK, stamp `escalated_at`, and stay silent on the
 * next wave. Without the stamp every audit pass re-files the same blocker.
 */
import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { escalateRemediationPending } from "@/nocowboy/roadmap/audit"
import { escalatedAtOf, escalationPendingOf } from "@/nocowboy/roadmap/remediation"
import { asTestValue } from "../fixture/typed"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(feature: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-escalation-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(
    join(root, "docs/roadmap.json"),
    JSON.stringify({ versions: [{ tag: "v1.0.0" }], features: [feature] }, null, 2) + "\n",
    "utf8",
  )
  return root
}

function read(root: string): any {
  return JSON.parse(readFileSync(join(root, "docs/roadmap.json"), "utf8")).features[0]
}

function fakeFiler() {
  const calls: Array<{ name: string; args: Record<string, unknown>; ctx: { projectDir: string; sessionID?: string } }> = []
  const file = asTestValue<typeof import("@/nocowboy/nutausik-client").callTool>(
    async (name: string, args: Record<string, unknown>, ctx: { projectDir: string; sessionID?: string }) => {
      calls.push({ name, args, ctx })
      return { ok: true as const, text: JSON.stringify({ id: "esc-1" }) }
    },
  )
  return { calls, file }
}

describe("escalateRemediationPending", () => {
  it("files a machine exhaustion once with the trail, then stays silent", async () => {
    const root = project({
      id: "bundle-budget",
      status: "blocked",
      remediation: {
        kind: "machine",
        attempts: 3,
        reason: "test:budgets failed: /blog/[slug] 140313 > 140000",
        why: "build-failure (cmd pnpm run test:budgets)",
        failed: [{ type: "cmd", target: "pnpm run test:budgets", kind: "build-failure" }],
        agents: ["architect", "worker", "reviewer"],
        strategy: ["architect", "worker", "reviewer"],
        escalation_pending: { kind: "machine", severity: "P1", at: "2026-11-14T00:00:00.000Z", attempts: 3 },
      },
    })
    const { calls, file } = fakeFiler()

    await escalateRemediationPending(root, "ses_test", file)

    expect(calls).toHaveLength(1)
    expect(calls[0]!.name).toBe("nutausik_escalate")
    expect(calls[0]!.args.severity).toBe("P1")
    expect(calls[0]!.args.task_id).toBe("bundle-budget")
    const reason = String(calls[0]!.args.reason)
    expect(reason).toContain("exhausted 3 repair strategies")
    expect(reason).toContain("pnpm run test:budgets")
    expect(reason).toContain("re-arm")

    const feature = read(root)
    expect(escalationPendingOf(feature)).toBeUndefined()
    expect(escalatedAtOf(feature)).toBeTruthy()

    // A second audit wave must not file the same escalation again.
    await escalateRemediationPending(root, "ses_test", file)
    expect(calls).toHaveLength(1)
  })

  it("files a human cause as P0 and never retries it", async () => {
    const root = project({
      id: "needs-token",
      status: "blocked",
      remediation: {
        kind: "human",
        attempts: 1,
        reason: "the deploy token is not available",
        why: "the cause is human",
        failed: [{ type: "cmd", target: "pnpm deploy" }],
        agents: [],
        strategy: [],
        escalation_pending: { kind: "human", severity: "P0", at: "2026-11-14T00:00:00.000Z", attempts: 1 },
      },
    })
    const { calls, file } = fakeFiler()

    await escalateRemediationPending(root, "ses_test", file)

    expect(calls).toHaveLength(1)
    expect(calls[0]!.args.severity).toBe("P0")
    expect(String(calls[0]!.args.reason)).toContain("human cause")
    expect(String(calls[0]!.args.reason)).toContain("will not retry")
  })

  it("backfills a legacy blocked row once, then stays silent (AC7)", async () => {
    // A row blocked before ADR-024: a remediation record and prose, no marker.
    const root = project({
      id: "legacy",
      status: "blocked",
      notes: "COMPLETION AUDIT failed 3 times — blocked for a human: budget",
      remediation: { kind: "machine", attempts: 3, reason: "budget", why: "build-failure", failed: [], agents: [] },
    })
    const { calls, file } = fakeFiler()

    await escalateRemediationPending(root, "ses_test", file)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args.severity).toBe("P1")
    expect(escalatedAtOf(read(root))).toBeTruthy()

    await escalateRemediationPending(root, "ses_test", file)
    expect(calls).toHaveLength(1)
  })

  it("does not escalate a blocked row that has no remediation record", async () => {
    // `blocked` for unmet dependencies is a scheduling state, not an audit failure.
    const root = project({ id: "waiting", status: "blocked", depends_on: ["x"] })
    const { calls, file } = fakeFiler()
    await escalateRemediationPending(root, "ses_test", file)
    expect(calls).toEqual([])
  })

  it("does nothing when no row asks for an escalation", async () => {
    const root = project({ id: "fine", status: "planned" })
    const { calls, file } = fakeFiler()
    await escalateRemediationPending(root, "ses_test", file)
    expect(calls).toEqual([])
  })

  it("keeps the marker when the transport fails, so the next wave retries", async () => {
    const root = project({
      id: "b",
      status: "blocked",
      remediation: {
        kind: "machine",
        attempts: 3,
        reason: "boom",
        why: "test-failure",
        failed: [],
        agents: [],
        escalation_pending: { kind: "machine", severity: "P1", at: "x", attempts: 3 },
      },
    })
    const failing = asTestValue<typeof import("@/nocowboy/nutausik-client").callTool>(async () => ({
      ok: false as const,
      error: { code: "unavailable" },
      status: 0,
    }))

    await escalateRemediationPending(root, "ses_test", failing)
    expect(escalationPendingOf(read(root))?.severity).toBe("P1")
  })
})
