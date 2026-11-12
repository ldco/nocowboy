// Contract tests for the agent prompts that drive an unattended roadmap run.
//
// These are not style checks. Each assertion pins a rule that a real 11.9 h run
// paid for: a conductor that split items into "stage 1 of 2" (twice the workers,
// each re-reading the project), reviewers that re-audited from scratch, and a
// `sleep 120` that waited for a background server instead of reading its logs.

import { describe, expect, it } from "bun:test"

import WORKER from "../../src/agent/prompt/worker.txt"
import WORKER_RU from "../../src/agent/prompt/worker.ru.txt"
import REVIEWER from "../../src/agent/prompt/reviewer.txt"
import REVIEWER_RU from "../../src/agent/prompt/reviewer.ru.txt"
import AUTO from "../../src/agent/prompt/auto.txt"
import AUTO_RU from "../../src/agent/prompt/auto.ru.txt"
import SOUL from "../../src/nocowboy/soul.txt"
import SOUL_RU from "../../src/nocowboy/soul.ru.txt"
import { readFileSync } from "node:fs"
import path from "node:path"

const flat = (text: string) => text.replace(/\s+/g, " ")

describe("worker prompt contract", () => {
  it("forbids delivering half a roadmap item", () => {
    expect(flat(WORKER)).toContain("Finish the WHOLE item in this session")
    expect(flat(WORKER)).toContain("Do not split a roadmap item into stages")
    expect(flat(WORKER)).toContain("a half-done item is not")
    // The old wording invited a partial handoff ("when your part is complete").
    expect(flat(WORKER)).not.toContain("When your part is complete")
  })

  it("tells the worker to batch independent tool calls", () => {
    expect(flat(WORKER)).toContain("Independent reads, greps and globs belong in ONE assistant message")
    expect(flat(WORKER_RU)).toContain("Независимые read, grep и glob — в ОДНОМ сообщении")
  })

  it("carries the same rules in the Russian prompt", () => {
    expect(flat(WORKER_RU)).toContain("Доведи WHOLE item за эту сессию")
    expect(flat(WORKER_RU)).not.toContain("Когда твоя часть готова")
  })

  it("bounds the worker to the seed scope, no whole-repo sweep", () => {
    expect(flat(WORKER)).toContain("That seed IS the task boundary")
    expect(flat(WORKER)).toContain("Do not")
    expect(flat(WORKER)).toContain("sweep the whole repository")
    expect(flat(WORKER_RU)).toContain("Этот seed И ЕСТЬ граница задачи")
    expect(flat(WORKER_RU)).toContain("Не обходи весь")
    expect(flat(WORKER_RU)).toContain("репозиторий")
  })
})

describe("reviewer prompt contract", () => {
  it("forbids sleeping to wait for a background process", () => {
    expect(flat(REVIEWER)).toContain("never `sleep` to wait")
    expect(flat(REVIEWER_RU)).toContain("никогда не `sleep`")
  })

  it("scopes a re-review to the findings and the diff", () => {
    expect(flat(REVIEWER)).toContain("Do not re-audit the whole item")
    expect(flat(REVIEWER_RU)).toContain("Не проводи полный аудит item'а заново")
  })
})

describe("silent reasoning contract", () => {
  it("forbids narrating the thinking instead of acting", () => {
    // The 2026-11-01 failure: a turn spent weighing "review now or commit?"
    // instead of doing either. The soul must say thinking is silent and the
    // turn starts with a tool call.
    expect(flat(SOUL)).toContain("Thinking is silent")
    expect(flat(SOUL)).toContain("The first line of a working turn is a tool call")
    expect(flat(SOUL)).not.toContain("Start every complex response with your reasoning")
    // Reflection is one memory call, and the memory type must be one that
    // exists (the old text said type: "reflection", which the store rejects).
    expect(flat(SOUL)).toContain("one `nutausik_memory_add`")
    expect(flat(SOUL)).not.toContain('type: "reflection"')
    // The pipeline split: a linear fix does not need a subagent, and a feature
    // recorded done does need the reviewer.
    expect(flat(SOUL)).toContain("A linear fix")
    expect(flat(SOUL)).toContain("reviewer is mandatory when the result is recorded as `done`")
    expect(flat(SOUL)).not.toContain("For EVERY task")
  })

  it("mirrors the rule into the Russian soul, which is what ru mode injects", () => {
    // session/system.ts returns SOUL_RU when isRU(), so an English-only edit
    // reaches nobody in the product's default language. Pin both sides.
    expect(flat(SOUL_RU)).toContain("Мышление молчаливое")
    expect(flat(SOUL_RU)).toContain("Первая строка рабочего turn")
    expect(flat(SOUL_RU)).not.toContain("Начинай каждый сложный ответ с рассуждения")
    expect(flat(SOUL_RU)).not.toContain('type: "reflection"')
    expect(flat(SOUL_RU)).not.toContain("Для КАЖДОЙ задачи")
    expect(flat(SOUL_RU)).toContain("Линейный фикс")
    expect(flat(SOUL_RU)).toContain("Reviewer обязателен")
  })

  it("decides the procedure instead of debating it", () => {
    // Delegation, review and commit are not judged per turn: the table decides,
    // and a question the rules answer is not a question.
    expect(flat(AUTO)).toContain("Procedure is decided, not debated")
    expect(flat(AUTO)).toContain("Do not spend a turn deciding whether to delegate, review, or commit")
    expect(flat(AUTO)).toContain("reviewer` attestation is mandatory. A roadmap item goes to `in_review` via `worktree review`")
    expect(flat(AUTO_RU)).toContain("Процедура решена, а не обсуждается")
    expect(flat(AUTO_RU)).toContain("attestation `reviewer` обязателен. Пункт роадмапа проходит `worktree review` (`in_review`)")
    // The old vague escape hatch ("when in doubt") is gone in both languages.
    expect(flat(AUTO)).not.toContain("When in doubt — do it yourself")
    expect(flat(AUTO_RU)).not.toContain("Сомневаешься — делай сам")
  })
})

// The 2026-11-12 incident: a full suite run through a pipe showed nothing until
// it exited (Bun buffers non-TTY stdout), was read as a hang, and was repeated
// for two hours. The rule is only real if it is on disk where every session
// loads it.
describe("long-run-output rule", () => {
  const rule = readFileSync(
    path.join(import.meta.dir, "../../../../.nocowboy/rules/long-run-output.md"),
    "utf-8",
  )

  it("routes long runs to a background process with a log file", () => {
    expect(rule).toContain("background_process")
    expect(rule).toContain("--log <file>")
    expect(rule).toContain("EXIT=")
  })

  it("forbids repeating an identical command after an empty output", () => {
    expect(rule).toContain("Повторять идентичную команду")
    expect(rule).toContain("не диагностика")
  })
})

describe("silent-reasoning rule", () => {
  const rule = readFileSync(
    path.join(import.meta.dir, "../../../../.nocowboy/rules/silent-reasoning.md"),
    "utf-8",
  )

  it("makes a working turn a tool call and forbids procedure monologue", () => {
    expect(rule).toContain("Каждый рабочий turn начинается с tool call")
    expect(rule).toContain("Процедура уже записана")
    expect(rule).toContain("Сомнение → минимальный обратимый шаг")
    expect(rule).toContain("Ревью и коммит — по таблице, без дебатов")
  })

  it("sends the agent to a deterministic source before deciding", () => {
    expect(rule).toContain("nutausik_memory_search")
    expect(rule).toContain("git log")
    expect(rule).toContain("attestation")
  })
})
