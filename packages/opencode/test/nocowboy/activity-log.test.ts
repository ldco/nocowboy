import { describe, expect, it } from "bun:test"
import { collectActivity, SYSTEM_SILENT_MS, systemStatusLine } from "@/nocowboy/components/activity-log"

describe("collectActivity", () => {
  it("lists running work first, then newest first with durations", () => {
    const entries = collectActivity({
      now: 10_000,
      messages: [{ id: "m1" }, { id: "m2" }],
      parts: {
        m1: [
          {
            id: "p1",
            type: "tool",
            tool: "read",
            state: { status: "completed", title: "Read src/a.ts", time: { start: 1_000, end: 1_400 } },
          },
        ],
        m2: [
          {
            id: "p2",
            type: "tool",
            tool: "worktree",
            state: {
              status: "running",
              title: "Worktree merge: ds-03",
              metadata: { progress: "→ Running tests\n" },
              time: { start: 9_000 },
            },
          },
        ],
      },
    })

    expect(entries.map((entry) => entry.tool)).toEqual(["worktree", "read"])
    expect(entries[0]).toMatchObject({ status: "running", durationMs: 1_000 })
    expect(entries[0]?.output).toContain("Running tests")
    expect(entries[1]).toMatchObject({ status: "success", durationMs: 400 })
  })

  it("marks failed and metadata-flagged commits as errors", () => {
    const entries = collectActivity({
      now: 5_000,
      messages: [{ id: "m1" }],
      parts: {
        m1: [
          { id: "p1", type: "tool", tool: "commit", state: { status: "error", error: "hooks failed", time: { start: 1_000, end: 2_000 } } },
          { id: "p2", type: "tool", tool: "commit", state: { status: "completed", metadata: { ok: false }, time: { start: 3_000, end: 4_000 } } },
        ],
      },
    })

    expect(entries.map((entry) => entry.status)).toEqual(["error", "error"])
  })

  it("ignores pending parts and non-tool parts", () => {
    const entries = collectActivity({
      now: 1_000,
      messages: [{ id: "m1" }],
      parts: {
        m1: [
          { id: "p1", type: "text" },
          { id: "p2", type: "tool", tool: "read", state: { status: "pending" } },
        ],
      },
    })
    expect(entries).toEqual([])
  })

  it("reports one system truth: auditing is never idle, silence is unresponsive", () => {
    expect(systemStatusLine({ busy: false, auditing: false, runningTools: 0, background: 0, silentMs: 0 })).toEqual({
      key: "activity.systemIdle",
      params: {},
    })
    expect(systemStatusLine({ busy: true, auditing: true, runningTools: 2, background: 0, silentMs: 1_000 })).toEqual({
      key: "activity.systemCompletionAudit",
      params: { tools: 2 },
    })
    expect(systemStatusLine({ busy: true, auditing: false, runningTools: 1, background: 0, silentMs: 1_000 })).toEqual({
      key: "activity.systemWorking",
      params: { tools: 1 },
    })
    expect(systemStatusLine({ busy: false, auditing: false, runningTools: 0, background: 3, silentMs: 0 })).toEqual({
      key: "activity.systemBackground",
      params: { count: 3 },
    })
    // A running tool is activity: a long build/sleep/audit must not be called
    // unresponsive just because it streams no tokens.
    expect(
      systemStatusLine({ busy: true, auditing: false, runningTools: 1, background: 0, silentMs: 120_000 }),
    ).toEqual({ key: "activity.systemWorking", params: { tools: 1 } })
    expect(
      systemStatusLine({ busy: true, auditing: true, runningTools: 1, background: 0, silentMs: 120_000 }),
    ).toEqual({ key: "activity.systemCompletionAudit", params: { tools: 1 } })
    // Only a busy turn with no tool in flight is genuinely silent.
    expect(
      systemStatusLine({ busy: true, auditing: false, runningTools: 0, background: 0, silentMs: SYSTEM_SILENT_MS }),
    ).toEqual({ key: "activity.systemUnresponsive", params: { seconds: 30 } })
  })
})
