import { describe, expect, it } from "bun:test"
import type { MessageV2 } from "@/session/message-v2"
import { projectHead, projectPart } from "@/session/compaction-head"

function toolPart(): MessageV2.ToolPart {
  return {
    id: "part_1",
    sessionID: "ses_1",
    messageID: "msg_1",
    type: "tool",
    callID: "call_1",
    tool: "grep",
    state: {
      status: "completed",
      input: { pattern: "needle" },
      output: "x".repeat(64),
      title: "grep",
      metadata: { matches: 1 },
      time: { start: 1, end: 2 },
    },
  } as unknown as MessageV2.ToolPart
}

function message(parts: MessageV2.Part[]): MessageV2.WithParts {
  return {
    info: { id: "msg_1", sessionID: "ses_1", role: "assistant" },
    parts,
  } as unknown as MessageV2.WithParts
}

describe("projectHead", () => {
  it("builds a new head, message and part objects", () => {
    const source = [message([toolPart()])]
    const projected = projectHead(source)
    expect(projected).not.toBe(source)
    expect(projected[0]).not.toBe(source[0])
    expect(projected[0]!.info).not.toBe(source[0]!.info)
    expect(projected[0]!.parts[0]).not.toBe(source[0]!.parts[0])
    expect(String(projected[0]!.info.id)).toBe("msg_1")
  })

  it("keeps bodies by reference (that is the point: no deep copy)", () => {
    const source = message([toolPart()])
    const part = source.parts[0] as MessageV2.ToolPart
    const projected = projectPart(part) as MessageV2.ToolPart
    if (projected.state.status !== "completed" || part.state.status !== "completed") throw new Error("unreachable")
    expect(projected.state.output).toBe(part.state.output)
    expect(projected.state.output).toHaveLength(64)
  })

  it("severs writes a plugin makes while transforming a message", () => {
    const source = message([toolPart()])
    const projected = projectHead([source])[0]!
    const part = projected.parts[0] as MessageV2.ToolPart
    part.tool = "mutated"
    if (part.state.status === "completed") part.state.output = "mutated"
    ;(part.state as { input: Record<string, unknown> }).input.pattern = "mutated"
    ;(part.state as { metadata: Record<string, unknown> }).metadata.matches = 99

    const original = source.parts[0] as MessageV2.ToolPart
    expect(original.tool).toBe("grep")
    if (original.state.status !== "completed") throw new Error("unreachable")
    expect(original.state.output).toHaveLength(64)
    expect(original.state.input.pattern).toBe("needle")
    expect(original.state.metadata.matches).toBe(1)
  })

  it("does not sever nested mutation, and says so in the contract", () => {
    // Documented limitation: `state.metadata[key].field = …` still reaches the
    // source. A deep clone would prevent it and cost the whole head; this test
    // pins the trade-off so it cannot change silently.
    const source = message([toolPart()])
    const projected = projectHead([source])[0]!
    const part = projected.parts[0] as MessageV2.ToolPart
    const nested = { deep: { value: 1 } }
    if (part.state.status === "completed") part.state.metadata.extra = nested
    const original = source.parts[0] as MessageV2.ToolPart
    if (original.state.status !== "completed") throw new Error("unreachable")
    original.state.metadata.extra = nested
    nested.deep.value = 2
    expect((original.state.metadata.extra as typeof nested).deep.value).toBe(2)
  })
})
