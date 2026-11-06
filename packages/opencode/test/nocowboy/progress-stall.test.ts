import { describe, expect, test } from "bun:test"
import {
  DEFAULT_PROGRESS_CONFIG,
  ProgressDetector,
  SessionProgressSource,
  groupAgents,
  resolveProgressConfig,
  type SessionProgressSnapshot,
} from "@/nocowboy/agent-teams"

const START = 1_700_000_000_000

function clock() {
  let now = START
  return {
    now: () => now,
    advance(ms: number) {
      now += ms
    },
    set(value: number) {
      now = value
    },
  }
}

function snapshot(patch: Partial<SessionProgressSnapshot> = {}): SessionProgressSnapshot {
  return {
    id: "agent-1",
    label: "Worker",
    messages: [],
    parts: {},
    ...patch,
  }
}

describe("stall threshold", () => {
  test("an agent is stalled exactly at the threshold and working one tick before it", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    detector.register("agent-1", { label: "Worker" })
    detector.mark("agent-1", "tool", "read package.json")

    fake.advance(59_999)
    expect(detector.get("agent-1")?.state).toBe("working")
    expect(detector.get("agent-1")?.idleMs).toBe(59_999)

    fake.advance(1)
    const view = detector.get("agent-1")
    expect(view?.state).toBe("stalled")
    expect(view?.idleMs).toBe(60_000)
    expect(view?.source).toBe("tool")
  })

  test("any successful fact refreshes the clock", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    detector.mark("agent-1", "tool", "first")
    fake.advance(50_000)
    detector.markEdit("agent-1", "src/a.ts")
    fake.advance(50_000)
    expect(detector.get("agent-1")?.state).toBe("working")
    expect(detector.get("agent-1")?.source).toBe("edit")
    fake.advance(10_000)
    expect(detector.get("agent-1")?.state).toBe("stalled")
  })

  test("the threshold is configurable and both sides of the boundary are exact", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 5_000 } })
    detector.mark("agent-1", "tool", "x")
    fake.advance(4_999)
    expect(detector.get("agent-1")?.state).toBe("working")
    fake.advance(1)
    expect(detector.get("agent-1")?.state).toBe("stalled")
  })
})

describe("no false positives", () => {
  test("a long single tool call stays working while it is in flight", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    detector.beginTool("agent-1", "bash:{\"command\":\"bun run build\"}")

    fake.advance(60_000 * 30)
    expect(detector.get("agent-1")?.state).toBe("working")
    expect(detector.get("agent-1")?.idleMs).toBe(0)

    detector.endTool("agent-1", true)
    fake.advance(60_000)
    expect(detector.get("agent-1")?.state).toBe("stalled")
  })

  test("a permission prompt is waiting, never stalled", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    detector.mark("agent-1", "tool", "read")
    fake.advance(10_000)
    detector.markWaiting("agent-1", "permission")

    fake.advance(60_000 * 60)
    expect(detector.get("agent-1")?.state).toBe("waiting")
    expect(detector.get("agent-1")?.waitingReason).toBe("permission")
  })

  test("clearing a wait starts a fresh threshold instead of stalling immediately", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    detector.mark("agent-1", "tool", "read")
    fake.advance(60_000 * 30)
    detector.markWaiting("agent-1", "question")
    fake.advance(60_000 * 30)
    expect(detector.get("agent-1")?.state).toBe("waiting")

    detector.clearWaiting("agent-1")
    fake.advance(59_999)
    expect(detector.get("agent-1")?.state).toBe("working")
    fake.advance(1)
    expect(detector.get("agent-1")?.state).toBe("stalled")
  })
})

describe("loop and zombie", () => {
  test("repeated identical facts become a loop; a different fact resets them", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { loopRepeats: 5, loopWindowMs: 60_000 } })
    for (let i = 0; i < 5; i++) detector.mark("agent-1", "tool", "same call")
    expect(detector.get("agent-1")?.state).toBe("loop")

    detector.mark("agent-1", "tool", "different call")
    expect(detector.get("agent-1")?.state).toBe("working")
  })

  test("identical facts outside the loop window are not a loop", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { loopRepeats: 3, loopWindowMs: 10_000 } })
    detector.mark("agent-1", "tool", "same call")
    fake.advance(6_000)
    detector.mark("agent-1", "tool", "same call")
    fake.advance(6_000)
    detector.mark("agent-1", "tool", "same call")
    expect(detector.get("agent-1")?.state).toBe("working")
  })

  test("a dead process is zombie even when it was waiting or in flight", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now })
    detector.beginTool("agent-1", "bash")
    detector.markWaiting("agent-1", "permission")
    detector.markProcessDead("agent-1")
    expect(detector.get("agent-1")?.state).toBe("zombie")

    detector.markProcessAlive("agent-1")
    expect(detector.get("agent-1")?.state).toBe("waiting")
  })
})

describe("configuration boundaries", () => {
  test("defaults match the documented ten-minute threshold", () => {
    expect(DEFAULT_PROGRESS_CONFIG.stallMs).toBe(600_000)
    expect(resolveProgressConfig()).toEqual(DEFAULT_PROGRESS_CONFIG)
  })

  test("valid values are accepted and mapped", () => {
    expect(resolveProgressConfig({ stall_ms: 1_000 })).toEqual({
      stallMs: 1_000,
      loopRepeats: DEFAULT_PROGRESS_CONFIG.loopRepeats,
      loopWindowMs: DEFAULT_PROGRESS_CONFIG.loopWindowMs,
    })
    expect(resolveProgressConfig({ loop_repeats: 2 })).toMatchObject({ loopRepeats: 2 })
    expect(resolveProgressConfig({ loop_window_ms: 1_000 })).toMatchObject({ loopWindowMs: 1_000 })
  })

  test("out-of-range values are rejected, not silently clamped", () => {
    for (const stall_ms of [0, -1, 999, 86_400_001, 1.5, Number.NaN]) {
      expect(() => resolveProgressConfig({ stall_ms })).toThrow(RangeError)
    }
    for (const loop_repeats of [0, 1, 101]) {
      expect(() => resolveProgressConfig({ loop_repeats })).toThrow(RangeError)
    }
    for (const loop_window_ms of [0, 999, 86_400_001]) {
      expect(() => resolveProgressConfig({ loop_window_ms })).toThrow(RangeError)
    }
  })
})

describe("session snapshot source", () => {
  test("a persistent diff does not refresh the clock; a changed diff does", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    const source = new SessionProgressSource(detector)
    const diff = [{ file: "src/a.ts", additions: 1, deletions: 0 }]

    source.update([snapshot({ diff })], fake.now())
    expect(detector.get("agent-1")?.source).toBe("git")

    fake.advance(60_000)
    source.update([snapshot({ diff })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("stalled")

    source.update([snapshot({ diff: [...diff, { file: "src/b.ts", additions: 2, deletions: 0 }] })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("working")
  })

  test("a content-only diff change (same line counts) is still progress", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    const source = new SessionProgressSource(detector)
    const first = [{ file: "src/a.ts", patch: "- a\n+ b", additions: 1, deletions: 1 }]

    source.update([snapshot({ diff: first })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("working")

    fake.advance(60_000)
    source.update([snapshot({ diff: first })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("stalled")

    source.update([snapshot({ diff: [{ ...first[0]!, patch: "- a\n+ c" }] })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("working")
  })

  test("a todo status change is progress and an unchanged todo is not", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    const source = new SessionProgressSource(detector)
    const todos = [{ content: "Implement", status: "in_progress" }]

    source.update([snapshot({ todos })], fake.now())
    fake.advance(60_000)
    source.update([snapshot({ todos })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("stalled")

    source.update([snapshot({ todos: [{ ...todos[0]!, status: "completed" }] })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("working")
  })

  test("a loop already completed before the first snapshot is reconstructed", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { loopRepeats: 5 } })
    const source = new SessionProgressSource(detector)
    const parts = Array.from({ length: 5 }, (_, index) => ({
      id: `part-${index}`,
      type: "tool",
      tool: "bash",
      state: {
        status: "completed",
        input: { command: "bun run test" },
        time: { start: START + index * 1_000, end: START + index * 1_000 + 500 },
      },
    }))

    source.update([snapshot({ messages: [{ id: "msg-1" }], parts: { "msg-1": parts } })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("loop")
  })

  test("pending input is waiting even when the snapshot is old", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    const source = new SessionProgressSource(detector)

    source.update([snapshot({ permissions: 1 })], fake.now())
    fake.advance(60_000 * 60)
    source.update([snapshot({ permissions: 1 })], fake.now())
    expect(detector.get("agent-1")?.state).toBe("waiting")

    source.update([snapshot({ questions: 1 })], fake.now())
    expect(detector.get("agent-1")?.waitingReason).toBe("question")
  })

  test("a running tool part keeps the agent working past the threshold", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 60_000 } })
    const source = new SessionProgressSource(detector)
    const running = snapshot({
      messages: [{ id: "msg-1" }],
      parts: {
        "msg-1": [
          {
            id: "part-1",
            type: "tool",
            tool: "bash",
            state: { status: "running", input: { command: "bun run build" }, time: { start: fake.now() } },
          },
        ],
      },
    })

    source.update([running], fake.now())
    fake.advance(60_000 * 20)
    source.update([running], fake.now())
    expect(detector.get("agent-1")?.state).toBe("working")

    const completed = snapshot({
      messages: [{ id: "msg-1" }],
      parts: {
        "msg-1": [
          {
            id: "part-1",
            type: "tool",
            tool: "bash",
            state: { status: "completed", input: { command: "bun run build" }, time: { start: START, end: fake.now() } },
          },
        ],
      },
    })
    source.update([completed], fake.now())
    fake.advance(60_000)
    source.update([completed], fake.now())
    expect(detector.get("agent-1")?.state).toBe("stalled")
  })
})

describe("problems grouping", () => {
  test("every state is present and agents land in their own group", () => {
    const fake = clock()
    const detector = new ProgressDetector({ now: fake.now, config: { stallMs: 1_000 } })
    detector.mark("waiting", "tool", "b")
    detector.markWaiting("waiting", "permission")
    detector.mark("stalled", "tool", "c")
    for (let i = 0; i < 5; i++) detector.mark("loop", "tool", "same")
    detector.markProcessDead("zombie")
    fake.advance(1_000)
    detector.mark("working", "tool", "a")

    const groups = groupAgents(detector.views())
    expect(groups.working.map((agent) => agent.id)).toContain("working")
    expect(groups.waiting.map((agent) => agent.id)).toEqual(["waiting"])
    expect(groups.stalled.map((agent) => agent.id)).toEqual(["stalled"])
    expect(groups.loop.map((agent) => agent.id)).toEqual(["loop"])
    expect(groups.zombie.map((agent) => agent.id)).toEqual(["zombie"])
  })
})
