import { describe, expect, test } from "bun:test"
import { directiveRecoveredFromFence, hasRouteAttempt, parseRoute, stripRouteDirective } from "@/session/router"

// The hub habitually wraps its whole reply in a code block. The fence rule exists
// so an EXAMPLE is never executed, but a fence that opens the reply and carries
// the handoff body IS the handoff. Twenty chains stopped silently on this
// distinction (last: 2026-11-15, the 1.28.0 planner was never dispatched).
describe("a directive that opens the reply inside a fence", () => {
  const wrapped = ["```", "#route: planner план релиза 1.28.0", "", "Разложи рефакторинг на тикеты.", "```"].join("\n")

  test("is a real handoff, not an example", () => {
    expect(hasRouteAttempt(wrapped)).toBe(true)
    expect(parseRoute(wrapped)).toEqual({
      agent: "planner",
      description: "план релиза 1.28.0",
      prompt: "Разложи рефакторинг на тикеты.",
    })
  })

  test("an example alone in a block stays an example", () => {
    const example = ["```", "#route: worker example", "```"].join("\n")
    expect(hasRouteAttempt(example)).toBe(false)
    expect(parseRoute(example)).toBeNull()
  })

  test("a block in the middle of prose stays an example", () => {
    const text = ["Вот пример:", "", "```", "#route: worker do it", "```", "", "Конец."].join("\n")
    expect(parseRoute(text)).toBeNull()
  })

  test("the recovered line is stripped from the routed body", () => {
    expect(stripRouteDirective(wrapped)).not.toContain("#route:")
  })

  // The recovery is visible to the caller: the session publishes
  // `route.directive.fenced` with the agent and the reason, so the shape is
  // reported instead of silently working.
  test("the caller can tell a recovered directive from a plain one", () => {
    expect(directiveRecoveredFromFence(wrapped)).toBe(true)
    expect(directiveRecoveredFromFence("#route: planner plan\nbody")).toBe(false)
    expect(directiveRecoveredFromFence(["```", "#route: worker example", "```"].join("\n"))).toBe(false)
  })
})
