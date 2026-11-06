import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const dir = path.join(import.meta.dir, "..", "..", "src", "agent", "prompt")
const agents = ["auto", "worker", "planner", "architect", "reviewer"]

describe("shipped agent prompts carry the quality bar", () => {
  for (const agent of agents) {
    for (const suffix of [".txt", ".ru.txt"]) {
      it(`${agent}${suffix} states the quality bar`, () => {
        const text = readFileSync(path.join(dir, agent + suffix), "utf8")
        expect(text).toMatch(/(Quality bar|Планка качества)/)
        // The invariant is the quality dimensions, not one magic phrase.
        expect(text).toMatch(/correct|коррект/i)
        expect(text).toMatch(/secur|безопас/i)
        expect(text).toMatch(/efficien|эффектив/i)
        expect(text).toMatch(/maintain|сопровожда/i)
        expect(text).toMatch(/YAGNI/)
      })
    }
  }

  it("auto routes failures to the agents instead of parking them", () => {
    const en = readFileSync(path.join(dir, "auto.txt"), "utf8")
    const ru = readFileSync(path.join(dir, "auto.ru.txt"), "utf8")
    expect(en).toMatch(/Failure routing/)
    expect(en).toContain("architect")
    expect(en).toContain("planner")
    expect(en).toContain("worker")
    expect(en).toContain("reviewer")
    expect(ru).toMatch(/Маршрутизация ошибок/)
    expect(ru).toContain("architect")
    expect(ru).toContain("planner")
    expect(ru).toContain("worker")
    expect(ru).toContain("reviewer")
  })
})
