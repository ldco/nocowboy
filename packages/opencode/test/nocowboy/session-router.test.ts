import { describe, expect, test } from "bun:test"
import {
  classifyHandoffTarget,
  describeDroppedHandoff,
  hasRouteDirective,
  normalizeHandoff,
  parseHandoff,
  parseHandoffAny,
  parseRoute,
  renderHandoff,
  routeToHandoff,
  stripRouteDirective,
} from "@/session/router"

const handoff = {
  target: "worker",
  reason: "design is done",
  context: "implement the widget in src/widget.ts",
  artifacts: ["docs/design.md"],
}

describe("structured Handoff", () => {
  test("parses a fenced handoff block", () => {
    const text = `prose\n\`\`\`handoff\n${JSON.stringify(handoff)}\n\`\`\`\ntrailing`
    expect(parseHandoff(text)).toEqual(handoff)
  })

  test("parses an inline #handoff JSON", () => {
    expect(parseHandoff(`#handoff: ${JSON.stringify(handoff)}`)).toEqual(handoff)
  })

  test("returns null on malformed JSON, missing target, or absence", () => {
    expect(parseHandoff("```handoff\n{not json}\n```")).toBeNull()
    expect(parseHandoff('```handoff\n{"reason":"x"}\n```')).toBeNull()
    expect(parseHandoff("no handoff here")).toBeNull()
  })

  test("normalizeHandoff defaults reason/context and filters non-string artifacts", () => {
    expect(normalizeHandoff({ target: " worker ", artifacts: ["a.md", 7, "", "b.md"] })).toEqual({
      target: "worker",
      reason: "",
      context: "",
      artifacts: ["a.md", "b.md"],
    })
    expect(normalizeHandoff({})).toBeNull()
    expect(normalizeHandoff("nope")).toBeNull()
  })

  test("renderHandoff round-trips through parseHandoff", () => {
    expect(parseHandoff(renderHandoff(handoff))).toEqual(handoff)
  })
})

describe("legacy #route: as a compatibility adapter", () => {
  const text = "#route: reviewer check the diff\nLook for regressions."

  test("the legacy parser still works", () => {
    expect(hasRouteDirective(text)).toBe(true)
    expect(parseRoute(text)).toEqual({
      agent: "reviewer",
      description: "check the diff",
      prompt: "Look for regressions.",
    })
  })

  test("routeToHandoff maps the directive onto the typed Handoff", () => {
    expect(routeToHandoff(parseRoute(text)!)).toEqual({
      target: "reviewer",
      reason: "check the diff",
      context: "Look for regressions.",
      artifacts: [],
    })
  })

  test("stripRouteDirective removes the legacy directive", () => {
    expect(stripRouteDirective(text)).toBe("Look for regressions.")
  })
})

describe("parseHandoffAny — one entry point for the session loop", () => {
  test("prefers the structured handoff", () => {
    const text = `\`\`\`handoff\n${JSON.stringify(handoff)}\n\`\`\`\n#route: reviewer other`
    expect(parseHandoffAny(text)).toEqual(handoff)
  })

  test("falls back to the legacy #route adapter", () => {
    expect(parseHandoffAny("#route: planner plan it")?.target).toBe("planner")
  })

  test("returns null when neither is present", () => {
    expect(parseHandoffAny("just a normal answer")).toBeNull()
  })
})

describe("classifyHandoffTarget — a dropped handoff is never silent", () => {
  test("a different user-facing agent is a hop", () => {
    expect(
      classifyHandoffTarget({
        target: "worker",
        currentAgent: "architect",
        resolved: { name: "worker" },
      }),
    ).toEqual({ action: "hop", agent: "worker" })
  })

  test("routing to the agent that just finished is a self drop", () => {
    expect(
      classifyHandoffTarget({
        target: "architect",
        currentAgent: "architect",
        resolved: { name: "architect" },
      }),
    ).toEqual({ action: "drop", reason: "self" })
  })

  test("a subagent target is dropped", () => {
    expect(
      classifyHandoffTarget({
        target: "scout",
        currentAgent: "worker",
        resolved: { name: "scout", mode: "subagent" },
      }),
    ).toEqual({ action: "drop", reason: "subagent" })
  })

  test("a hidden internal agent is dropped", () => {
    expect(
      classifyHandoffTarget({
        target: "title",
        currentAgent: "worker",
        resolved: { name: "title", hidden: true },
      }),
    ).toEqual({ action: "drop", reason: "hidden" })
  })

  test("an unresolved target is an unknown drop", () => {
    expect(
      classifyHandoffTarget({ target: "nobody", currentAgent: "worker", resolved: undefined }),
    ).toEqual({ action: "drop", reason: "unknown" })
  })

  test("without a current agent only self is impossible — a real target hops", () => {
    expect(
      classifyHandoffTarget({ target: "worker", currentAgent: undefined, resolved: { name: "worker" } }),
    ).toEqual({ action: "hop", agent: "worker" })
  })
})

describe("describeDroppedHandoff — the toast text explains why", () => {
  test("a self drop names the current agent and the valid roles", () => {
    const toast = describeDroppedHandoff({ reason: "self", currentAgent: "architect", target: "architect" })
    expect(toast.title).toBe("Handoff ignored")
    expect(toast.message).toContain("architect")
    for (const role of ["planner", "worker", "reviewer", "auto"]) {
      expect(toast.message).toContain(role)
    }
  })

  test("the hop limit is reported distinctly", () => {
    const toast = describeDroppedHandoff({ reason: "hop-limit", currentAgent: "worker", target: "reviewer" })
    expect(toast.message).toContain("8 hops")
  })
})
