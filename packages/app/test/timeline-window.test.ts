import { describe, expect, it } from "bun:test"
import { SessionTimeline } from "../src/state/timeline"
import {
  MAX_SEEN_DELTAS,
  TIMELINE_WINDOW_MIN_MESSAGES,
  estimateViewBytes,
  planViewTrim,
  trimView,
  valueBytes,
} from "../src/state/timeline-window"
import type { Part, WithParts } from "../src/api/types"

function textPart(id: string, messageID: string, text: string): Part {
  return { id, sessionID: "ses_1", messageID, type: "text", text }
}

function toolPart(id: string, messageID: string, output: string): Part {
  return {
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    tool: "grep",
    callID: `call_${id}`,
    state: {
      status: "completed",
      input: { pattern: "needle" },
      output,
      title: "grep needle",
      metadata: { matches: 1 },
      time: { start: 1, end: 2 },
    },
  }
}

function message(id: string, parts: Part[]): WithParts {
  return { info: { id, sessionID: "ses_1", role: "assistant" }, parts }
}

function session(count: number, outputSize = 4_096): WithParts[] {
  return Array.from({ length: count }, (_, index) =>
    message(`msg_${index}`, [toolPart(`part_${index}`, `msg_${index}`, "x".repeat(outputSize))]),
  )
}

describe("valueBytes", () => {
  it("charges UTF-16 width for strings", () => {
    expect(valueBytes("abc")).toBe(6)
  })

  it("survives cyclic structures", () => {
    const node: Record<string, unknown> = { name: "cycle" }
    node.self = node
    expect(valueBytes(node)).toBeGreaterThan(0)
  })
})

describe("trimView", () => {
  it("drops a tool body but keeps the identity and status the UI renders", () => {
    const view = { ...toView(toolPart("p1", "m1", "x".repeat(8_192))) }
    const trimmed = trimView(view)
    expect(trimmed.trimmed).toBe(true)
    expect(trimmed.tool?.status).toBe("completed")
    expect(trimmed.tool?.title).toBe("grep needle")
    expect(trimmed.tool?.output).toBe("")
    expect(estimateViewBytes(trimmed)).toBeLessThan(estimateViewBytes(view) / 4)
  })

  it("drops text and inline data: urls", () => {
    const text = trimView({ ...toView(textPart("p1", "m1", "hello")) })
    expect(text.text).toBe("")
    const file = trimView({
      ...toView({ id: "f1", sessionID: "ses_1", messageID: "m1", type: "file", mime: "image/png", url: `data:image/png;base64,${"A".repeat(4096)}` }),
    })
    expect(file.url).toBe("")
  })
})

function toView(part: Part) {
  const view: import("../src/state/timeline").PartView = {
    id: part.id,
    messageID: part.messageID,
    sessionID: part.sessionID,
    type: part.type,
  }
  if (part.type === "text") view.text = part.text ?? ""
  if (part.type === "tool") {
    view.tool = {
      name: part.tool ?? "tool",
      status: part.state?.status ?? "pending",
      title: part.state?.title,
      input: part.state?.input,
      output: part.state?.output,
      error: part.state?.error,
      metadata: part.state?.metadata,
    }
  }
  if (part.type === "file") {
    view.url = part.url
    view.mime = part.mime
  }
  return view
}

describe("planViewTrim", () => {
  const views = (count: number, outputSize = 4_096) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => {
        const part = toView(toolPart(`part_${index}`, `msg_${index}`, "x".repeat(outputSize)))
        return [part.id, part]
      }),
    )
  const messages = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `msg_${index}`, role: "assistant", partIDs: [`part_${index}`] }))

  it("does nothing while the session fits the budget", () => {
    const plan = planViewTrim({ messages: messages(30), parts: views(30, 100) })
    expect(plan.messageIDs).toEqual([])
    expect(plan.before).toBe(plan.after)
  })

  it("keeps the newest window in full", () => {
    const plan = planViewTrim({ messages: messages(TIMELINE_WINDOW_MIN_MESSAGES), parts: views(TIMELINE_WINDOW_MIN_MESSAGES, 4_000_000), budgetBytes: 1024 })
    expect(plan.messageIDs).toEqual([])
    expect(plan.overBudget).toBe(true)
  })

  it("trims a contiguous prefix and bounds a 2000-part session", () => {
    const plan = planViewTrim({ messages: messages(2_000), parts: views(2_000), budgetBytes: 2 * 1024 * 1024 })
    expect(plan.messageIDs.length).toBeGreaterThan(1_000)
    expect(plan.after).toBeLessThanOrEqual(2 * 1024 * 1024)
    const trimmed = new Set(plan.messageIDs)
    let cut = 0
    while (cut < 2_000 && trimmed.has(`msg_${cut}`)) cut++
    expect(cut).toBe(plan.messageIDs.length)
    expect(cut).toBeLessThanOrEqual(2_000 - TIMELINE_WINDOW_MIN_MESSAGES)
  })

  it("is idempotent", () => {
    const plan = planViewTrim({ messages: messages(100), parts: views(100), budgetBytes: 64 * 1024 })
    expect(plan.messageIDs.length).toBeGreaterThan(0)
    const trimmed = new Set(plan.messageIDs)
    const next = Object.fromEntries(
      Object.entries(views(100)).map(([id, view], index) => [
        id,
        trimmed.has(`msg_${index}`) ? trimView(view) : view,
      ]),
    )
    expect(planViewTrim({ messages: messages(100), parts: next, budgetBytes: 64 * 1024 }).messageIDs).toEqual([])
  })
})

describe("SessionTimeline retention", () => {
  it("keeps a 2000-part / 4 KB session bounded and reports what it dropped", () => {
    const timeline = new SessionTimeline()
    timeline.hydrate(session(2_000))
    const before = timeline.retainedBytes()
    expect(before).toBeGreaterThan(8 * 1024 * 1024)

    const plan = timeline.trim({ budgetBytes: 2 * 1024 * 1024 })
    expect(plan.messageIDs.length).toBeGreaterThan(1_000)

    const after = timeline.retainedBytes()
    expect(after).toBeLessThan(before / 4)
    expect(after).toBeLessThanOrEqual(2 * 1024 * 1024)

    const snapshot = timeline.snapshot()
    expect(Object.keys(snapshot.trimmed).length).toBe(plan.messageIDs.length)
    expect(snapshot.trimmed[plan.messageIDs[0]!]).toBe(true)
    // The newest window still carries its body.
    const newest = snapshot.messages.at(-1)!
    expect(snapshot.trimmed[newest.id]).toBeUndefined()
    const newestPart = snapshot.parts[newest.partIDs[0]!]
    expect(newestPart?.tool?.output).toHaveLength(4_096)
  })

  it("refills a trimmed message and clears the marker", () => {
    const timeline = new SessionTimeline()
    timeline.hydrate(session(100))
    const plan = timeline.trim({ budgetBytes: 64 * 1024 })
    const victim = plan.messageIDs[0]!
    expect(timeline.isTrimmed(victim)).toBe(true)

    const restored = message(victim, [toolPart(`part_${victim.split("_")[1]}`, victim, "y".repeat(4_096))])
    expect(timeline.hydrateMessage(restored)).toBe(true)
    expect(timeline.isTrimmed(victim)).toBe(false)
    const snapshot = timeline.snapshot()
    const partID = snapshot.messages.find((item) => item.id === victim)!.partIDs[0]!
    expect(snapshot.parts[partID]?.tool?.output).toHaveLength(4_096)
  })

  it("bounds the delta dedupe guard instead of leaking one string per token", () => {
    const timeline = new SessionTimeline()
    for (let index = 0; index < MAX_SEEN_DELTAS + 500; index++) {
      timeline.apply({
        id: `evt_${index}`,
        type: "message.part.delta",
        properties: {
          sessionID: "ses_1",
          messageID: `msg_${index}`,
          partID: `part_${index}`,
          field: "text",
          delta: "x",
        },
      })
    }
    expect(timeline.seenDeltaCount()).toBeLessThanOrEqual(MAX_SEEN_DELTAS)
  })

  it("still dedupes a replayed delta id", () => {
    const timeline = new SessionTimeline()
    const event = {
      id: "evt_same",
      type: "message.part.delta",
      properties: { sessionID: "ses_1", messageID: "msg_1", partID: "part_1", field: "text", delta: "ab" },
    }
    expect(timeline.apply(event)).toBe(true)
    expect(timeline.apply(event)).toBe(false)
    expect(timeline.snapshot().parts["part_1"]?.text).toBe("ab")
  })
})
