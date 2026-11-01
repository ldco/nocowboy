/**
 * Auto is the dispatcher: it switches to the right primary agent with `#route`
 * inside the same session, and reserves `task` for real parallelism/isolation.
 *
 * These assertions guard the prompt contract itself — the plumbing that makes
 * `#route` actually run the routed turn is exercised in test/session/prompt.test.ts.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const prompt = (name: string) => readFileSync(join(import.meta.dir, "../../src/agent/prompt", name), "utf8")

const variants = [
  ["en", prompt("auto.txt")],
  ["ru", prompt("auto.ru.txt")],
] as const

const routers = [
  ["en", prompt("router.txt")],
  ["ru", prompt("router.ru.txt")],
] as const

describe("auto prompt: the cascade is a chain of #route directives", () => {
  for (const [lang, text] of variants) {
    test(`${lang}: every cascade stage is reachable by #route`, () => {
      for (const agent of ["architect", "planner", "worker", "reviewer"]) {
        expect(text).toMatch(new RegExp(`#route:\\s*${agent}\\b`))
      }
      expect(text).toMatch(/#route:\s*auto\b/)
    })

    test(`${lang}: never delegates a cascade step through task(subagent_type)`, () => {
      expect(text).not.toContain("task(subagent_type")
    })

    test(`${lang}: still reserves task for parallelism and isolation`, () => {
      expect(text).toMatch(/parallel|параллел/i)
      expect(text).toMatch(/isolat|изоляц/i)
      expect(text).toMatch(/`task`/)
    })

    test(`${lang}: a single linear step is done by auto itself`, () => {
      expect(text).toMatch(/(edit|правка)\s*→\s*(test|тест)\s*→\s*(commit|коммит)/i)
    })
  }

  test("the feature loop chains architect → planner → worker → reviewer in order", () => {
    const loop = prompt("auto.txt")
    const order = ["architect", "planner", "worker", "reviewer"].map((agent) => loop.indexOf(`#route: ${agent}`))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })
})

describe("router prompt: #route is a same-session switch, not a subagent", () => {
  for (const [lang, text] of routers) {
    test(`${lang}: documents the directive and the in-place agent switch`, () => {
      expect(text).toMatch(/#route:\s*<agent_name>|#route:\s*<имя_агента>/)
      expect(text).toMatch(/session|сессии/i)
      expect(text).toMatch(/`task`/)
    })

    test(`${lang}: keeps task for parallelism/isolation only`, () => {
      expect(text).not.toContain("task(subagent_type")
      expect(text).toMatch(/parallel|параллел/i)
      expect(text).toMatch(/isolat|изоляц/i)
    })
  }
})
