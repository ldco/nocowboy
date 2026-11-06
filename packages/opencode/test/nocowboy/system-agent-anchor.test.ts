import { afterEach, describe, expect, test } from "bun:test"
import { SystemPrompt } from "../../src/session/system"

afterEach(() => {
  SystemPrompt.setLang(undefined)
})

describe("agentAnchor", () => {
  test("names the active agent and forbids carrying over the previous role (en)", () => {
    SystemPrompt.setLang("en")
    const anchor = SystemPrompt.agentAnchor({
      name: "architect",
      description: "Designs solutions before implementation.",
    })

    expect(anchor).toContain("`architect`")
    expect(anchor).toContain("Act ONLY")
    expect(anchor).toContain("#route:")
    // The role anchor must not repeat the identity text that precedes it.
    expect(anchor.toLowerCase()).not.toContain("your identity")
  })

  test("names the active agent and forbids carrying over the previous role (ru)", () => {
    SystemPrompt.setLang("ru")
    const anchor = SystemPrompt.agentAnchor({
      name: "architect",
      description: "Проектирует решение до реализации.",
    })

    expect(anchor).toContain("`architect`")
    expect(anchor).toContain("Действуй ТОЛЬКО")
    expect(anchor).toContain("#route:")
    expect(anchor.toLowerCase()).not.toContain("не твоя идентичность")
  })

  test("still names the agent when description is missing", () => {
    SystemPrompt.setLang("en")
    const anchor = SystemPrompt.agentAnchor({ name: "worker" })
    expect(anchor).toContain("`worker`")
    expect(anchor).toContain("no description")
  })
})
