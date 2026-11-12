/**
 * A custom `<config>/agent/<name>.md` replaces the native prompt wholesale.
 * The `#route` protocol is not part of that override and used to disappear
 * with it, silently disabling the same-session cascade. finalizePrompts()
 * re-attaches the protocol after the config merge.
 */
import { describe, expect, test } from "bun:test"
import { finalizePrompts } from "@/nocowboy/agent"

describe("finalizePrompts", () => {
  test("re-attaches #route to a prompt override", () => {
    const agents: Record<string, { prompt?: string }> = {
      auto: { prompt: "# custom auto\nDo everything yourself." },
    }
    finalizePrompts(agents, "en")
    expect(agents.auto.prompt).toContain("## Agent handoff: `#route`")
    // Only `auto` routes: a role ends its turn by handing control back, so the
    // re-attached protocol teaches `#route: auto`, not a role-to-role hop.
    expect(agents.auto.prompt).toContain("#route: auto")
    expect(agents.auto.prompt).toContain("# custom auto")
  })

  test("uses the Russian protocol for lang=ru", () => {
    const agents: Record<string, { prompt?: string }> = { worker: { prompt: "custom" } }
    finalizePrompts(agents, "ru")
    expect(agents.worker.prompt).toContain("## Передача агента: `#route`")
    expect(agents.worker.prompt).toContain("#route: auto")
  })

  test("does not duplicate a protocol the native prompt already carries", () => {
    const agents: Record<string, { prompt?: string }> = {
      worker: { prompt: "native\n\n## Agent handoff: `#route`\nbody" },
    }
    finalizePrompts(agents, "en")
    const prompt = agents.worker.prompt ?? ""
    expect(prompt.match(/## Agent handoff: `#route`/g)).toHaveLength(1)
  })

  test("skips a prompt that already documents the directive format", () => {
    const agents: Record<string, { prompt?: string }> = {
      auto: { prompt: "#route: <agent> <reason>\nbody" },
    }
    finalizePrompts(agents, "en")
    expect(agents.auto.prompt).toBe("#route: <agent> <reason>\nbody")
  })

  test("leaves non-user-facing agents alone", () => {
    const agents: Record<string, { prompt?: string }> = { compaction: { prompt: "summary" } }
    finalizePrompts(agents, "en")
    expect(agents.compaction.prompt).toBe("summary")
  })

  test("fills a missing prompt with the protocol", () => {
    const agents: Record<string, { prompt?: string }> = { planner: {} }
    finalizePrompts(agents, "en")
    expect(agents.planner.prompt).toContain("## Agent handoff: `#route`")
  })
})
