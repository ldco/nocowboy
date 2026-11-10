import { describe, expect, it } from "bun:test"
import type { Part } from "@nocowboy/sdk/v2"
import {
  PART_WINDOW_BYTES,
  PART_WINDOW_MIN_MESSAGES,
  REFETCH_RETRY_MS,
  dueRefetches,
  estimatePartBytes,
  estimateValueBytes,
  isMessageTrimmed,
  isPartTrimmed,
  planTrim,
  trimPart,
  visibleTrimmedIDs,
} from "../../../../src/cli/cmd/tui/context/part-window"

function textPart(id: string, text: string): Part {
  return { id, sessionID: "ses_1", messageID: "msg_1", type: "text", text } as Part
}

function toolPart(id: string, output: string): Part {
  return {
    id,
    sessionID: "ses_1",
    messageID: "msg_1",
    type: "tool",
    callID: `call_${id}`,
    tool: "grep",
    state: {
      status: "completed",
      input: { pattern: "needle" },
      output,
      title: "grep needle",
      metadata: { matches: 1 },
      time: { start: 1, end: 2 },
    },
  } as Part
}

function attachmentPart(id: string, url: string): Part {
  return {
    id,
    sessionID: "ses_1",
    messageID: "msg_1",
    type: "file",
    mime: "image/png",
    filename: "shot.png",
    url,
    source: { type: "file", path: "shot.png", text: { value: "x".repeat(4096), start: 0, end: 1 } },
  } as unknown as Part
}

describe("estimateValueBytes", () => {
  it("charges UTF-16 width for strings and recurses into containers", () => {
    expect(estimateValueBytes("abc")).toBe(6)
    expect(estimateValueBytes({ key: "abc" })).toBeGreaterThan(estimateValueBytes("abc"))
    expect(estimateValueBytes([1, 2, 3])).toBeGreaterThanOrEqual(24)
  })

  it("survives cyclic metadata instead of hanging", () => {
    const node: Record<string, unknown> = { name: "cycle" }
    node.self = node
    expect(estimateValueBytes(node)).toBeGreaterThan(0)
  })

  it("mirrors real part growth: output dominates a tool part", () => {
    const small = estimatePartBytes(toolPart("t1", "x".repeat(16)))
    const large = estimatePartBytes(toolPart("t2", "x".repeat(16_384)))
    // 16 KiB of output costs ~32 KiB of UTF-16, minus the 16-byte sample.
    expect(large - small).toBeGreaterThan(32_000)
  })
})

describe("trimPart", () => {
  it("drops tool output but keeps the shape a renderer needs", () => {
    const trimmed = trimPart(toolPart("t1", "very long output".repeat(1000))) as Extract<Part, { type: "tool" }>
    expect(isPartTrimmed(trimmed)).toBe(true)
    expect(trimmed.state.status).toBe("completed")
    if (trimmed.state.status !== "completed") throw new Error("unreachable")
    expect(trimmed.state.output).toBe("")
    expect(trimmed.state.title).toBe("grep needle")
    expect(trimmed.state.time.end).toBe(2)
    expect(trimmed.tool).toBe("grep")
    expect(estimatePartBytes(trimmed)).toBeLessThan(2_000)
  })

  it("drops text bodies and inline data: urls", () => {
    expect((trimPart(textPart("x", "hello")) as Extract<Part, { type: "text" }>).text).toBe("")
    const file = trimPart(attachmentPart("f", `data:image/png;base64,${"A".repeat(10_000)}`)) as Extract<
      Part,
      { type: "file" }
    >
    expect(file.url).toBe("")
    expect(file.source?.text.value).toBe("")
    expect(estimatePartBytes(file)).toBeLessThan(1_000)
  })

  it("keeps a path-like url (it is cheap and the renderer shows it)", () => {
    const file = trimPart(attachmentPart("f", "file:///tmp/shot.png")) as Extract<Part, { type: "file" }>
    expect(file.url).toBe("file:///tmp/shot.png")
  })
})

describe("planTrim", () => {
  it("does not trim a session that fits the budget", () => {
    const messages = Array.from({ length: 30 }, (_, index) => ({ id: `msg_${index}` }))
    const parts = Object.fromEntries(messages.map((message) => [message.id, [toolPart(`p_${message.id}`, "x".repeat(100))]]))
    const plan = planTrim({ messages, parts })
    expect(plan.messageIDs).toEqual([])
    expect(plan.before).toBe(plan.after)
  })

  it("keeps the newest window in full even when one message is huge", () => {
    const messages = Array.from({ length: PART_WINDOW_MIN_MESSAGES }, (_, index) => ({ id: `msg_${index}` }))
    const parts = Object.fromEntries(
      messages.map((message, index) => [message.id, [toolPart(`p_${index}`, "x".repeat(index === 0 ? 4_000_000 : 10))]]),
    )
    const plan = planTrim({ messages, parts, budgetBytes: 1024 })
    expect(plan.messageIDs).toEqual([])
  })

  it("bounds a 2000-part / 4 KB-output session to the budget", () => {
    const messages = Array.from({ length: 2_000 }, (_, index) => ({ id: `msg_${index}` }))
    const parts = Object.fromEntries(
      messages.map((message, index) => [message.id, [toolPart(`p_${index}`, `${index}`.padStart(4, "0").repeat(1_024))]]),
    )
    const plan = planTrim({ messages, parts, budgetBytes: 2 * 1024 * 1024 })

    expect(plan.messageIDs.length).toBeGreaterThan(1_000)
    expect(plan.after).toBeLessThan(plan.before)
    expect(plan.after).toBeLessThanOrEqual(2 * 1024 * 1024)

    // The window is a contiguous prefix: everything older than the cut is
    // trimmed, everything at or after it is retained, so there is no gap in
    // the middle of the scrollback.
    const trimmed = new Set(plan.messageIDs)
    let cut = 0
    while (cut < messages.length && trimmed.has(messages[cut]!.id)) cut++
    expect(cut).toBe(plan.messageIDs.length)
    expect(cut).toBeLessThanOrEqual(messages.length - PART_WINDOW_MIN_MESSAGES)
    for (let index = cut; index < messages.length; index++) {
      expect(trimmed.has(messages[index]!.id)).toBe(false)
    }
  })

  it("is idempotent: applying a plan and planning again yields nothing", () => {
    const messages = Array.from({ length: 100 }, (_, index) => ({ id: `msg_${index}` }))
    const parts = Object.fromEntries(
      messages.map((message, index) => [message.id, [toolPart(`p_${index}`, "y".repeat(4_096))]]),
    )
    const first = planTrim({ messages, parts, budgetBytes: 64 * 1024 })
    expect(first.messageIDs.length).toBeGreaterThan(0)
    const trimmed = new Set(first.messageIDs)
    const next = Object.fromEntries(
      messages.map((message) => [
        message.id,
        trimmed.has(message.id) ? parts[message.id]!.map(trimPart) : parts[message.id]!,
      ]),
    )
    expect(planTrim({ messages, parts: next, budgetBytes: 64 * 1024 }).messageIDs).toEqual([])
    expect(trimmed.size).toBeGreaterThan(0)
    for (const id of trimmed) expect(isMessageTrimmed(next[id])).toBe(true)
  })

  it("never reports a message whose bodies are already gone", () => {
    const messages = [{ id: "msg_0" }, { id: "msg_1" }]
    const parts = { msg_0: [trimPart(toolPart("p0", "z".repeat(10_000)))], msg_1: [toolPart("p1", "z".repeat(10_000))] }
    const plan = planTrim({ messages, parts, budgetBytes: 1, minMessages: 0 })
    expect(plan.messageIDs).toEqual(["msg_1"])
  })

  it("uses the documented 64 MiB budget by default", () => {
    expect(PART_WINDOW_BYTES).toBe(64 * 1024 * 1024)
  })
})

describe("visibleTrimmedIDs", () => {
  const rows = [
    { id: "msg_a", y: 0, height: 3 },
    { id: "msg_b", y: 3, height: 3 },
    { id: "msg_c", y: 6, height: 3 },
    { y: 9, height: 1 },
  ]

  it("returns only trimmed rows that intersect the viewport", () => {
    expect(visibleTrimmedIDs({ rows, viewportTop: 0, viewportHeight: 6, trimmed: { msg_a: true, msg_b: true } })).toEqual([
      "msg_a",
      "msg_b",
    ])
  })

  it("ignores trimmed rows outside the viewport and untrimmed rows inside it", () => {
    expect(visibleTrimmedIDs({ rows, viewportTop: 6, viewportHeight: 3, trimmed: { msg_a: true, msg_c: true } })).toEqual([
      "msg_c",
    ])
  })

  it("includes a row that touches the viewport edge", () => {
    // msg_b ends exactly at the top of a viewport starting at 6.
    expect(visibleTrimmedIDs({ rows, viewportTop: 6, viewportHeight: 3, trimmed: { msg_b: true } })).toEqual(["msg_b"])
  })

  it("skips rows without an id", () => {
    expect(visibleTrimmedIDs({ rows, viewportTop: 9, viewportHeight: 1, trimmed: {} })).toEqual([])
  })
})

describe("dueRefetches", () => {
  it("returns each id once per retry window", () => {
    const attempts = new Map<string, number>()
    const first = dueRefetches({ ids: ["msg_a", "msg_b"], attempts, now: 1_000 })
    expect(first).toEqual(["msg_a", "msg_b"])
    // Same frame-ish call: nothing due, no second request per id.
    expect(dueRefetches({ ids: ["msg_a", "msg_b"], attempts, now: 1_001 })).toEqual([])
    // A failed refetch is retried after the window, not on every frame.
    expect(dueRefetches({ ids: ["msg_a"], attempts, now: 1_000 + REFETCH_RETRY_MS })).toEqual(["msg_a"])
  })

  it("keeps an untried id due while another is throttled", () => {
    const attempts = new Map<string, number>()
    dueRefetches({ ids: ["msg_a"], attempts, now: 0 })
    expect(dueRefetches({ ids: ["msg_a", "msg_c"], attempts, now: 10 })).toEqual(["msg_c"])
  })

  it("uses the documented retry window", () => {
    expect(REFETCH_RETRY_MS).toBe(5_000)
  })
})
