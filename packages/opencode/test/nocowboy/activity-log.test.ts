import { describe, expect, it } from "bun:test"
import { collectActivity } from "@/nocowboy/components/activity-log"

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
})
