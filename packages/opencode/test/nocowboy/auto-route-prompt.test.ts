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

    test(`${lang}: auto never edits files itself — even a one-line change routes to worker`, () => {
      expect(text).toMatch(/#route:\s*worker\b/)
      expect(text).toMatch(/(typo|опечатк|one.line|одна строка)/i)
      expect(text).not.toMatch(/do the work yourself|делай сам в этой сессии/i)
    })

    test(`${lang}: a task without acceptance criteria routes to planner before worker`, () => {
      expect(text).toMatch(/acceptance criteria[^\n]*#route:\s*planner/)
      expect(text).toMatch(/never send it straight to worker|никогда не отправляй её сразу в worker/)
    })
  }

  test("the feature loop chains architect → planner → worker → reviewer in order", () => {
    const text = prompt("auto.txt")
    const start = text.indexOf("## Feature loop")
    const end = text.indexOf("## When `task` IS correct")
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const loop = text.slice(start, end)
    const order = ["architect", "planner", "worker", "reviewer"].map((agent) => loop.indexOf(`#route: ${agent}`))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })
})

describe("router prompt: #route is a same-session switch, not a subagent", () => {
  for (const [lang, text] of routers) {
    test(`${lang}: documents the directive and the in-place agent switch`, () => {
      // Only `auto` routes: the shared router prompt no longer teaches a role to
      // call another role directly (that is the loop), it hands the turn back.
      expect(text).toMatch(/#route:\s*auto/)
      expect(text).toMatch(/Only `auto` routes|Маршрутизирует только `auto`/)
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

describe("self-route guard: no main agent routes to itself", () => {
  const mainAgents = ["architect", "planner", "worker", "reviewer", "auto"] as const

  test("every main prompt (en + ru) forbids a self #route", () => {
    for (const agent of mainAgents) {
      expect(prompt(`${agent}.txt`)).toContain(
        "Never emit `#route:` targeting the agent you already are. A self-route is ignored; route only to a different role.",
      )
      expect(prompt(`${agent}.ru.txt`)).toContain(
        "Никогда не пиши `#route:` на агента, которым уже являешься. Self-route игнорируется; передавай ход только другой роли.",
      )
    }
  })
})
