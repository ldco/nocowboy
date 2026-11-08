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
    expect(anchor).toContain("only authoritative source")
    // The anchor must not name the auto agent when the turn is architect.
    expect(anchor).not.toContain("`auto`")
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
    expect(anchor).toContain("единственный авторитетный источник")
    // The anchor must not name the auto agent when the turn is architect.
    expect(anchor).not.toContain("`auto`")
  })

  test("auto is the sole authoritative identity and never leaks the architect role (en)", () => {
    SystemPrompt.setLang("en")
    const anchor = SystemPrompt.agentAnchor({ name: "auto" })

    expect(anchor).toContain("`auto`")
    expect(anchor).toContain("only authoritative source")
    // A previous architect turn must not bleed into this turn's identity.
    expect(anchor).not.toContain("`architect`")
  })

  test("auto is the sole authoritative identity and never leaks the architect role (ru)", () => {
    SystemPrompt.setLang("ru")
    const anchor = SystemPrompt.agentAnchor({ name: "auto" })

    expect(anchor).toContain("`auto`")
    expect(anchor).toContain("единственный авторитетный источник")
    // A previous architect turn must not bleed into this turn's identity.
    expect(anchor).not.toContain("`architect`")
  })

  test("still names the agent when description is missing", () => {
    SystemPrompt.setLang("en")
    const anchor = SystemPrompt.agentAnchor({ name: "worker" })
    expect(anchor).toContain("`worker`")
    expect(anchor).toContain("no description")
  })
})
