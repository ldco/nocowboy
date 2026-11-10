import { describe, expect, it } from "bun:test"
import { readFile } from "fs/promises"
import path from "path"
import type { MessageV2 } from "@/session/message-v2"
import { initialPruneScan, scanPrunePage } from "@/session/prune-plan"

const SRC = path.join(import.meta.dir, "../../src")

async function source(relative: string): Promise<string> {
  return readFile(path.join(SRC, relative), "utf8")
}

/**
 * The data-loss invariant of the prune/capture path.
 *
 * Pruning hides tool output from the *model context* (message-v2 does that from
 * `time.compacted`). The persisted `state.output` is UI history, so no code on
 * this path may clear it. A behavioural test cannot observe the absence of a
 * write that must not happen, so this file pins the contract lexically — the
 * same shape the audit gates in this repo use for "must never" rules.
 */
describe("prune never destroys persisted tool output", () => {
  it("compaction.prune does not clear state.output or state.error", async () => {
    const text = await source("session/compaction.ts")
    const start = text.indexOf("const prune = Effect.fn")
    expect(start).toBeGreaterThan(-1)
    const end = text.indexOf("const processCompaction", start)
    const body = text.slice(start, end === -1 ? undefined : end)
    expect(body).toContain("part.state.time.compacted = Date.now()")
    expect(body).not.toMatch(/\boutput\s*[:=]\s*(""|''|undefined|null)/)
    expect(body).not.toMatch(/\berror\s*[:=]\s*(""|''|undefined|null)/)
  })

  it("scanPrunePage returns the same parts, output untouched", () => {
    const output = "x".repeat(4_096)
    const part = {
      id: "part_1",
      sessionID: "ses_1",
      messageID: "msg_1",
      type: "tool",
      callID: "call_1",
      tool: "grep",
      state: { status: "completed", input: {}, output, title: "grep", metadata: {}, time: { start: 1, end: 2 } },
    } as unknown as MessageV2.Part
    // The part must sit older than the two protected turns, otherwise the scan
    // never looks at it (that is the invariant of prune, not a fixture detail).
    const page = [
      { info: { id: "msg_0", sessionID: "ses_1", role: "assistant" }, parts: [part] },
      { info: { id: "msg_1", sessionID: "ses_1", role: "user" }, parts: [] },
      { info: { id: "msg_2", sessionID: "ses_1", role: "assistant" }, parts: [] },
      { info: { id: "msg_3", sessionID: "ses_1", role: "user" }, parts: [] },
      { info: { id: "msg_4", sessionID: "ses_1", role: "assistant" }, parts: [] },
    ] as unknown as MessageV2.WithParts[]

    const { targets } = scanPrunePage({
      messages: page,
      scan: initialPruneScan(),
      protect: 1,
      estimate: (text) => text.length,
    })
    expect(targets).toHaveLength(1)
    const target = targets[0]!
    expect(String(target.id)).toBe("part_1")
    if (target.state.status !== "completed") throw new Error("unreachable")
    expect(target.state.output).toBe(output)
  })

  it("the compaction export envelope no longer ships the whole head", async () => {
    const text = await source("session/compaction.ts")
    expect(text).not.toContain("selectedContext: selected.head")
  })
})
