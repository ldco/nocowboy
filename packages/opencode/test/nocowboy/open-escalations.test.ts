import { describe, expect, it } from "bun:test"
import { hasBlockingEscalation } from "@/nocowboy/session/open-escalations"

// ADR-015 §3: only a P0 routed to the human with `blocking: true` stops the
// autonomous loop. P1/P2 are work, never a stop.
describe("hasBlockingEscalation", () => {
  it("is false with nothing open", () => {
    expect(hasBlockingEscalation([])).toBe(false)
  })

  it("is true for a blocking P0", () => {
    expect(
      hasBlockingEscalation([{ id: "p0", severity: "P0", reason: "root guard", blocking: true }]),
    ).toBe(true)
  })

  it("is false for a P0 the human did not mark blocking", () => {
    expect(hasBlockingEscalation([{ id: "p0", severity: "P0", reason: "root guard" }])).toBe(false)
  })

  it("is false for a blocking flag on a lower severity", () => {
    expect(
      hasBlockingEscalation([
        { id: "p1", severity: "P1", reason: "review", blocking: true },
        { id: "p2", severity: "P2", reason: "backlog", blocking: true },
      ]),
    ).toBe(false)
  })
})
