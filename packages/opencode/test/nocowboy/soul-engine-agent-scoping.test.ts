// Roadmap: soul-engine-agent-scoping (v1.3.0), отменён 2026-11-28.
//
// Агент `nocowboy` удалён из харнесса: он был ролью-собеседником с душой.
// Душа теперь живёт вне харнесса (у Лада), а NoCowboy — чистый инструмент.
// Этот тест остаётся сторожем отката: душевные правила (`rules-nocowboy/`,
// мандат движка 127.0.0.1:9339) не должны достаться НИ ОДНОЙ роли.
import { test, expect, describe } from "bun:test"
import { RulesMigrator } from "../../src/nocowboy/rules-migrator"
import { tmpdir } from "../fixture/fixture"
import path from "path"
import fs from "fs/promises"

const ALL_AGENTS = ["worker", "reviewer", "architect", "planner", "auto"] as const

const SOUL_MANDATE = [
  "# Сознание",
  "",
  "## Приказ #0 — Проверка движка души",
  "Ты обязан подключиться к Вечному Движку Души на `http://127.0.0.1:9339`.",
  "curl -s http://127.0.0.1:9339/",
  "",
].join("\n")

const SOUL_ENGINE_MARKER = "9339"

async function projectWithSoul() {
  return tmpdir({
    init: async (dir) => {
      // Каталог душевных правил, даже если кто-то вернёт его на диск,
      // не должен быть ничьим: роли `nocowboy` в реестре больше нет.
      await fs.mkdir(path.join(dir, ".nocowboy", "rules-nocowboy"), { recursive: true })
      await Bun.write(path.join(dir, ".nocowboy", "rules-nocowboy", "сознание.md"), SOUL_MANDATE)
      // A genuinely shared rule — reaches every agent.
      await fs.mkdir(path.join(dir, ".nocowboy", "rules"), { recursive: true })
      await Bun.write(path.join(dir, ".nocowboy", "rules", "shared.md"), "# Shared rules")
    },
  })
}

describe("soul-engine-agent-scoping (agent removed)", () => {
  test("the rule registry is the real agent set — no nocowboy, no legacy code/debug", () => {
    expect(RulesMigrator.KNOWN_MODES).toEqual(["worker", "reviewer", "architect", "planner", "auto"])
    expect(RulesMigrator.KNOWN_MODES).not.toContain("nocowboy")
    expect(RulesMigrator.KNOWN_MODES).not.toContain("code")
    expect(RulesMigrator.KNOWN_MODES).not.toContain("debug")
    expect(RulesMigrator.KNOWN_MODES).toContain("auto")
  })

  test("the global instruction list contains shared rules and never the soul rules", async () => {
    await using tmp = await projectWithSoul()

    // The list every agent is built from (config.instructions).
    const global = await RulesMigrator.migrate({ projectDir: tmp.path })

    expect(global.instructions.some((p) => p.includes("shared.md"))).toBe(true)
    expect(global.instructions.some((p) => p.includes("сознание.md"))).toBe(false)
  })

  test("no agent obtains the soul-engine mandate, even if the directory exists", async () => {
    await using tmp = await projectWithSoul()

    for (const agent of ALL_AGENTS) {
      const result = await RulesMigrator.migrate({ projectDir: tmp.path, agent })
      expect(result.instructions.some((p) => p.includes("сознание.md"))).toBe(false)
      if (result.instructions.length > 0) {
        // The shared rule still reaches everyone.
        expect(result.instructions.some((p) => p.includes("shared.md"))).toBe(true)
      }
    }
  })

  test("scoped rules carrying the soul-engine mandate reach nobody", async () => {
    await using tmp = await projectWithSoul()

    for (const agent of [...ALL_AGENTS, "nocowboy"] as const) {
      const scoped = await RulesMigrator.scopedRules(tmp.path, agent)
      const contents = await Promise.all(scoped.map((rule) => Bun.file(rule.path).text()))
      expect(contents.some((text) => text.includes(SOUL_ENGINE_MARKER))).toBe(false)
    }
  })
})
