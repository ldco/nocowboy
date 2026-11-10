import { describe, expect, it } from "bun:test"
import type { MessageV2 } from "@/session/message-v2"
import { PRUNE_MAX_TOKENS, initialPruneScan, scanPrunePage } from "@/session/prune-plan"

function toolPart(input: {
  id: string
  tool?: string
  output: string
  compacted?: boolean
  status?: "completed" | "running"
}): MessageV2.ToolPart {
  return {
    id: input.id,
    sessionID: "ses_1",
    messageID: "msg",
    type: "tool",
    callID: `call_${input.id}`,
    tool: input.tool ?? "grep",
    state:
      input.status === "running"
        ? { status: "running", input: {}, time: { start: 1 } }
        : {
            status: "completed",
            input: {},
            output: input.output,
            title: input.tool ?? "grep",
            metadata: {},
            time: { start: 1, end: 2, ...(input.compacted ? { compacted: 3 } : {}) },
          },
  } as unknown as MessageV2.ToolPart
}

function user(id: string): MessageV2.WithParts {
  return { info: { id, sessionID: "ses_1", role: "user" }, parts: [] } as unknown as MessageV2.WithParts
}

function assistant(id: string, parts: MessageV2.Part[] = [], summary = false): MessageV2.WithParts {
  return {
    info: { id, sessionID: "ses_1", role: "assistant", ...(summary ? { summary: true } : {}) },
    parts,
  } as unknown as MessageV2.WithParts
}

const estimate = (text: string) => text.length

describe("scanPrunePage", () => {
  it("never scans the newest two turns — they are what the model is working with", () => {
    const page = [
      assistant("a1", [toolPart({ id: "p1", output: "x".repeat(500) })]),
      user("u2"),
      assistant("a2", [toolPart({ id: "p2", output: "x".repeat(700) })]),
    ]
    const { targets, scan } = scanPrunePage({ messages: page, scan: initialPruneScan(), protect: 1, estimate })
    expect(targets).toEqual([])
    expect(scan.total).toBe(0)
    expect(scan.turns).toBe(1)
  })

  it("protects everything inside the protect window", () => {
    // Only `a0` is older than the two newest turns, so it is the only message
    // the scan looks at; it fits the protect window, so nothing is pruned.
    const page = [
      assistant("a0", [toolPart({ id: "p0", output: "x".repeat(500) })]),
      user("u1"),
      assistant("a1", [toolPart({ id: "p1", output: "x".repeat(700) })]),
      user("u2"),
      assistant("a2", [toolPart({ id: "p2", output: "x".repeat(900) })]),
    ]
    const { targets, scan } = scanPrunePage({ messages: page, scan: initialPruneScan(), protect: 1_000, estimate })
    expect(targets).toEqual([])
    expect(scan.total).toBe(500)
    expect(scan.pruned).toBe(0)
  })

  it("prunes output older than the protect window and counts it", () => {
    const page = [
      assistant("aold", [toolPart({ id: "old", output: "a".repeat(5_000) })]),
      user("u0"),
      assistant("a0", [toolPart({ id: "p0", output: "b".repeat(5_000) })]),
      user("u1"),
      assistant("a1", [toolPart({ id: "p1", output: "c".repeat(5_000) })]),
      user("u2"),
      assistant("a2", [toolPart({ id: "p2", output: "d".repeat(5_000) })]),
    ]
    const { targets, scan } = scanPrunePage({ messages: page, scan: initialPruneScan(), protect: 7_000, estimate })
    expect(targets.map((part) => String(part.id))).toEqual(["old"])
    expect(scan.pruned).toBe(5_000)
    expect(scan.total).toBe(10_000)
  })

  it("stops at the summary boundary and never prunes across it", () => {
    const page = [
      assistant("asum", [toolPart({ id: "sum", output: "z".repeat(9_000) })], true),
      user("u0"),
      assistant("a1", [toolPart({ id: "new", output: "z".repeat(9_000) })]),
      user("u1"),
      assistant("a2", [toolPart({ id: "newer", output: "z".repeat(9_000) })]),
      user("u2"),
      assistant("a3", [toolPart({ id: "newest", output: "z".repeat(9_000) })]),
    ]
    const { targets, scan } = scanPrunePage({ messages: page, scan: initialPruneScan(), protect: 1, estimate })
    expect(targets.map((part) => String(part.id))).toEqual(["new"])
    expect(scan.done).toBe(true)
  })

  it("stops at an already-compacted part, exactly like the old loop", () => {
    const page = [
      assistant("aold", [toolPart({ id: "old", output: "z".repeat(9_000) })]),
      user("u0"),
      assistant("a1", [
        toolPart({ id: "done", output: "z".repeat(9_000), compacted: true }),
        toolPart({ id: "fresh", output: "z".repeat(9_000) }),
      ]),
      user("u1"),
      assistant("a2", [toolPart({ id: "newer", output: "z".repeat(9_000) })]),
      user("u2"),
      assistant("a3", [toolPart({ id: "newest", output: "z".repeat(9_000) })]),
    ]
    const { targets, scan } = scanPrunePage({ messages: page, scan: initialPruneScan(), protect: 1, estimate })
    // `fresh` is newer than the compacted part and is collected; `old` sits
    // behind the boundary and is not.
    expect(targets.map((part) => String(part.id))).toEqual(["fresh"])
    expect(scan.done).toBe(true)
  })

  it("skips protected tools and unfinished parts", () => {
    const page = [
      assistant("a0", [
        toolPart({ id: "skill", tool: "skill", output: "z".repeat(9_000) }),
        toolPart({ id: "running", output: "z".repeat(9_000), status: "running" }),
        toolPart({ id: "grep", output: "z".repeat(9_000) }),
      ]),
      user("u1"),
      assistant("a1", [toolPart({ id: "p1", output: "z".repeat(9_000) })]),
      user("u2"),
      assistant("a2", [toolPart({ id: "p2", output: "z".repeat(9_000) })]),
    ]
    const { targets } = scanPrunePage({ messages: page, scan: initialPruneScan(), protect: 1, estimate })
    expect(targets.map((part) => String(part.id))).toEqual(["grep"])
  })

  it("reports the budget stop so the caller reads no further pages", () => {
    const page = [
      assistant("a0", [toolPart({ id: "huge", output: "z".repeat(PRUNE_MAX_TOKENS + 1) })]),
      user("u1"),
      assistant("a1", [toolPart({ id: "p1", output: "z".repeat(9_000) })]),
      user("u2"),
      assistant("a2", [toolPart({ id: "p2", output: "z".repeat(9_000) })]),
    ]
    const { targets, scan } = scanPrunePage({ messages: page, scan: initialPruneScan(), protect: 1, estimate })
    expect(targets.map((part) => String(part.id))).toEqual(["huge"])
    expect(scan.budget).toBe(true)
    expect(scan.done).toBe(false)
  })

  it("carries the two-turn state across pages", () => {
    const newestPage = [user("u2"), assistant("a2", [toolPart({ id: "p2", output: "z".repeat(5_000) })])]
    const olderPage = [
      assistant("a0", [toolPart({ id: "p0", output: "z".repeat(5_000) })]),
      user("u1"),
      assistant("a1", [toolPart({ id: "p1", output: "z".repeat(5_000) })]),
    ]
    const first = scanPrunePage({ messages: newestPage, scan: initialPruneScan(), protect: 1, estimate })
    expect(first.targets).toEqual([])
    expect(first.scan.turns).toBe(1)
    const second = scanPrunePage({ messages: olderPage, scan: first.scan, protect: 1, estimate })
    expect(second.targets.map((part) => String(part.id))).toEqual(["p0"])
  })
})
